"""Second stage of a cloud scan: everything that comes after the room mesh, so the app can show the room first.

From a finished capture (raw_scan.scraw, optional raw_geo.scraw, mesh_da3.bin + manifest_da3.json and, when the photo
outline job made it, photo_labels.json) this lays the scan out the way the laptop tools read it, then runs:
  seam_level.py      colour steps where the scan's photos meet evened out (rewrites mesh.bin)      [--seam]
  dump_pieces.mjs    the furniture pieces, cut with the app's own code (same ids as the app)
  recognize.py       the furniture found again in wide pictures drawn from the scan (GPU outlines), the pieces the
                     rest takes; regroup.json for the app and viewer                                    [--recognize]
  simplify_pieces.py clean, closed furniture pieces for moving (rebuilt/<id>.glb + pieces.json)
  patch_holes.py     hole patches on the floor, walls and ceiling (holefill/patches.glb + .json)
  level_patches.py   their tone evened out to the scan round them
  flat_surfaces.py   the ceiling and walls as clean flat pictures of all photos together (holefill/flat.glb)
  fit_check.py       with --recognize: a solid model that does not look like its scan is not used, and the scanned
                     bits a model lost are drawn with it (regroup.json)
Each step's seconds go to stage2.json. A failing step is reported there and the others still run.

  wall_openings.mjs, wall_parts.py, wall_look.py  where the doors, windows, curtains, cabinets, shelves, pipes and pictures
                     are in the walls, for the app's wall paint: openings.json                          [--openings]
usage: stage2.py <work dir> <tools dir> [--seam] [--recognize] [--openings] [--no-pieces] [--no-holes]
  tools dir holds holefill/*.py, splat-test/*.{py,mjs} ; ../apps/ecommerce/src/features/scanspace/core/*.js beside it (repo layout)
"""
import json, os, shutil, struct, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import numpy as np

work = Path(sys.argv[1]); tools = Path(sys.argv[2]); flags = set(sys.argv[3:])
scan = work / 'scan'; scan.mkdir(parents=True, exist_ok=True)
report = {'steps': {}}
t_all = time.time()


def header_of(b):
    n = struct.unpack('<I', b[8:12])[0]
    return json.loads(b[12:12 + n]), 12 + n


def unpack_photos(raw, prefix):
    h, base = header_of(raw)
    for i, k in enumerate(h.get('keyframes') or []):
        n = int(k.get('jpegLength') or 0)
        if n > 0:
            off = base + int(k.get('jpegOffset') or 0)
            (scan / f'{prefix}_{i}.jpg').write_bytes(raw[off:off + n])
    return h


def cam_cv(k):
    """OpenCV camera-to-world and K of a photo as it is stored: the sensor image, turned as its `orientation` says (6:
    clockwise, the phone held upright; 1: as it is, held sideways)."""
    arr = lambda v: np.array(json.loads(v) if isinstance(v, str) else v, dtype=np.float64)
    T = arr(k['cameraTransform']).reshape(4, 4).T
    c2w = T @ np.diag([1, -1, -1, 1])
    fx, fy, cx, cy = arr(k['intrinsics'])[[0, 4, 6, 7]]
    Ws, Hs = k['imageWidth'], k['imageHeight']
    turned = int(k.get('orientation') or 6)
    tw, th = k.get('texWidth') or (Hs if turned in (6, 8) else Ws), k.get('texHeight') or (Ws if turned in (6, 8) else Hs)
    s = (th if turned in (6, 8) else tw) / Ws
    Rus, K = {6: ([[0, -1, 0], [1, 0, 0], [0, 0, 1]], [fy, fx, Hs - cy, cx]), 8: ([[0, 1, 0], [-1, 0, 0], [0, 0, 1]], [fy, fx, cy, Ws - cx]),
              3: (np.diag([-1, -1, 1]), [fx, fy, Ws - cx, Hs - cy])}.get(turned, (np.eye(3), [fx, fy, cx, cy]))
    Rus, K = np.array(Rus, float), [x * s for x in K]
    out = np.eye(4); out[:3, :3] = c2w[:3, :3] @ Rus.T; out[:3, 3] = c2w[:3, 3]
    return out, K, tw, th


def step(name, fn):
    t0 = time.time()
    try:
        fn()
        report['steps'][name] = {'ok': True, 'sec': round(time.time() - t0, 1)}
    except Exception as exc:  # noqa: BLE001 - one step failing leaves the others
        report['steps'][name] = {'ok': False, 'sec': round(time.time() - t0, 1), 'error': str(exc)[-500:]}
    print(name, report['steps'][name], flush=True)


def run(cmd, timeout=900):
    p = subprocess.run([str(c) for c in cmd], capture_output=True, text=True, timeout=timeout)
    if p.returncode != 0:
        raise RuntimeError((p.stderr or p.stdout)[-500:])
    return p.stdout


def layout():
    raw = (work / 'raw_scan.scraw').read_bytes()
    h = unpack_photos(raw, 'kf')
    cams = [(f'kf_{i}.jpg', k) for i, k in enumerate(h['keyframes'])]
    if (work / 'raw_geo.scraw').exists():
        g = unpack_photos((work / 'raw_geo.scraw').read_bytes(), 'geo')
        cams += [(f'geo_{i}.jpg', k) for i, k in enumerate(g.get('keyframes') or [])]
    shutil.copy(work / 'mesh_da3.bin', scan / 'mesh.bin')
    manifest = json.loads((work / 'manifest_da3.json').read_text())
    # (floorLift: the floor as the mesh step found it, where the phone's guess was off)
    h['floorY'] = float(h.get('floorY') or 0) + float(manifest.get('floorLift') or 0)
    min_x, min_z, floor_y = float(h.get('minX') or 0), float(h.get('minZ') or 0), h['floorY']
    polygon = [{'x': float(p[0]) - min_x, 'z': float(p[1]) - min_z} for p in h.get('polygon') or []]
    ceiling = float(h.get('ceilingHeight') or 2.5)
    # the app moves the walls and ceiling to where the cloud mesh shows them (applyRoomFit in store.js) and cuts the
    # pieces in that room: the same room here, or pieces get other ids and the phone finds no patch or model for them
    fit = manifest.get('roomFit') or {}
    to, frm = fit.get('floorPolygon') or [], fit.get('fromFloorPolygon') or []
    if to and len(frm) == len(polygon) and all(abs(p[k] - q[k]) <= 0.011 for p, q in zip(polygon, frm) for k in 'xz'):
        polygon = [{'x': float(p['x']), 'z': float(p['z'])} for p in to]
    if fit.get('ceilingHeight') and abs(ceiling - float(fit['fromCeilingHeight'])) <= 0.011:
        ceiling = float(fit['ceilingHeight'])
    report['cut'] = {'floorPolygon': polygon, 'ceilingHeight': ceiling}     # the room the pieces were cut in
    (scan / 'header.json').write_text(json.dumps(h))
    (scan / 'room-preview.json').write_text(json.dumps({'ceiling_height_m': ceiling,
                                                        'metadata': {'scanMesh': manifest, 'floorPolygon': polygon}}))
    frames = []
    for name, k in cams:
        if not (scan / name).exists(): continue
        c2w, K, tw, th = cam_cv(k)
        frames.append({'file': name, 'c2w': c2w.tolist(), 'K': K, 'w': tw, 'h': th})
    (work / 'cameras.json').write_text(json.dumps({'frames': frames, 'roomOffset': [min_x, floor_y, min_z]}))


py = sys.executable
step('layout', layout)
if '--seam' in flags:
    step('seam_level', lambda: run([py, tools / 'holefill' / 'seam_level.py', scan]))
labels = work / 'photo_labels.json'
step('pieces', lambda: run(['node', tools / 'splat-test' / 'dump_pieces.mjs', scan, work / 'pieces.json']
                           + ([labels] if labels.exists() else [])))
# what the photos show on the walls, looked at beside the rest
looking = None
if '--openings' in flags and report['steps']['layout']['ok']:
    def look():
        print(run(['node', tools / 'recognize' / 'wall_openings.mjs', 'photos', scan, work / 'wall_photos.json'], 90)[-300:])
        print(run([py, tools / 'recognize' / 'wall_parts.py', scan, work / 'wall_photos.json', work / 'wall_labels.json'], 300)[-300:])
    def look_closer():
        # (what looks like wall to the photos' labels: a flat door, cabinets, shelves, pipes)
        print(run(['node', tools / 'recognize' / 'wall_openings.mjs', 'flat', scan, work / 'wall_flat.json', labels], 90)[-300:])
        print(run([py, tools / 'recognize' / 'wall_look.py', scan, work / 'wall_flat.json', work / 'wall_look.json'], 330)[-300:])
    two = ThreadPoolExecutor(2)
    looking = two.submit(look)
    closer = two.submit(look_closer) if os.environ.get('LOOK_FN') else None
# the simplified pieces and the hole patches need nothing from each other: both at once, on their own cores
recognized = False
if '--recognize' in flags and report['steps'].get('pieces', {}).get('ok'):
    step('recognize', lambda: print(run([py, tools / 'recognize' / 'recognize.py', work])[-1500:]))
    recognized = report['steps']['recognize']['ok']
    if (work / 'recognize_times.json').exists():
        report['steps']['recognize']['times'] = json.loads((work / 'recognize_times.json').read_text())
    if not recognized and (work / 'pieces_shape.json').exists():
        shutil.copy(work / 'pieces_shape.json', work / 'pieces.json')   # (the shape step's pieces, as without it)
jobs = {}
env = {}
if '--no-pieces' not in flags and report['steps'].get('pieces', {}).get('ok'):
    # (recognized pieces: models a little finer, and photos must agree with the scanned colour, as the viewer's were made)
    jobs['simplify_pieces'] = [py, tools / 'splat-test' / 'simplify_pieces.py', scan, work / 'pieces.json', '0.015' if recognized else '0.02', work / 'cameras.json']
    if recognized:
        env['simplify_pieces'] = {'PIECE_TEX_MATCH': '1'}
if '--no-holes' not in flags and report['steps'].get('pieces', {}).get('ok'):
    jobs['patch_holes'] = [py, tools / 'holefill' / 'patch_holes.py', scan, work / 'pieces.json', work / 'cameras.json']
t_par = time.time()
procs = {k: (time.time(), subprocess.Popen([str(c) for c in v], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                                          env={**os.environ, **env.get(k, {})})) for k, v in jobs.items()}
for k, (t0, pr) in procs.items():
    out, _ = pr.communicate(timeout=900)
    report['steps'][k] = {'ok': pr.returncode == 0, 'sec': round(time.time() - t0, 1)}
    if pr.returncode != 0: report['steps'][k]['error'] = (out or '')[-500:]
    notes = [ln for ln in (out or '').splitlines() if ln.startswith(('AI fill', 'floor:', 'LAMA'))]
    if notes: report['steps'][k]['aiFill'] = ' | '.join(notes)[-600:]
    marks = [ln for ln in (out or '').splitlines() if ln.endswith(' s')]      # (how far it was when: for speed work)
    if marks: report['steps'][k]['times'] = ' | '.join(marks)[-900:]
    print(k, report['steps'][k], flush=True)
# the patches' broad tone brought to the scan round them (no grey block with hard edges on a darker wall)
if report['steps'].get('patch_holes', {}).get('ok'):
    step('level_patches', lambda: print(run([py, tools / 'holefill' / 'level_patches.py', scan, work / 'pieces.json', scan / 'holefill'])[-300:]))
# the clean ceiling and walls take what they miss from the patches; the rest goes on beside them
flat = None
if report['steps'].get('patch_holes', {}).get('ok'):
    def flat_surfaces():
        run(['node', tools / 'recognize' / 'wall_openings.mjs', 'walls', scan, work / 'walls.json'] + ([labels] if labels.exists() else []), 90)
        out = run([py, tools / 'holefill' / 'flat_surfaces.py', scan, work / 'cameras.json', work / 'walls.json'], 400)
        if not (scan / 'holefill' / 'flat.glb').exists(): raise RuntimeError(out[-400:])
        print(out[-900:])
    flat = ThreadPoolExecutor(1).submit(step, 'flat_surfaces', flat_surfaces)
# a part of a piece the cut left on the wall (a chair's back), found by the hole patches: into the piece's model
def fit_check():
    rb = scan / 'rebuilt'
    out = run([py, tools / 'recognize' / 'fit_check.py', work, work / 'pieces.json', rb, work / 'regroup_new.json', work / 'regroup.json', rb / 'pieces.json.n'])
    (rb / 'pieces.json').replace(rb / 'pieces_all.json')
    (rb / 'pieces.json.n').replace(rb / 'pieces.json')
    print(out[-1500:])
if recognized and report['steps'].get('simplify_pieces', {}).get('ok'):
    step('fit_check', fit_check)
if all(report['steps'].get(k, {}).get('ok') for k in ('simplify_pieces', 'patch_holes')):
    step('piece_parts', lambda: run([py, tools / 'holefill' / 'piece_parts.py', scan, work / 'pieces.json', scan / 'holefill' / 'patches.json']))
if looking:
    def openings():
        looking.result()
        print(run(['node', tools / 'recognize' / 'wall_openings.mjs', 'find', scan, work / 'wall_labels.json', work / 'openings.json',
                   labels, work / 'regroup.json', work / 'wall_look.json'], 120)[-300:])
    if closer:
        step('look_closer', closer.result)      # (without it the list is made of the photos' labels alone)
    step('openings', openings)
if flat: flat.result()
report['sec'] = round(time.time() - t_all, 1)
(work / 'stage2.json').write_text(json.dumps(report, indent=1))
print(json.dumps(report))
