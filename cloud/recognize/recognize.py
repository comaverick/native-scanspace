"""Furniture recognition for a finished cloud scan (second stage, after the shape step's pieces).

The scan's own photos are close-ups: they almost never show a whole bed or cabinet, so outlines on them give parts.
Instead the room is drawn from its 3D scan in wide, stepped-back pictures; in those Grounding DINO finds boxes of
household things and SAM 2 (the outline_photos GPU function) outlines each box, each piece of the shape step and
everything else it finds by itself. A shape is a piece when the same 3D shape comes back in the outlines of many views
(view consensus); the best set that does not overlap is picked (integer programming), each kept to its connected body,
and the table rule keeps a chair apart from its desk. Same rules and settings for every room.

Writes in <work>: pieces.json (the new pieces, for the solid models and the hole fill; the shape step's is kept as
pieces_shape.json) and regroup_new.json (the piece list the app and viewer take, "replace": the whole cut).

usage: recognize.py <stage2 work dir>
  RECOG_OUTLINES=<file.pkl>  outlines already made (tests): no GPU call
  OUTLINE_APP=<modal app>    where outline_photos runs (default: SCANSPACE_APP_NAME or scanspace-da3)
"""
import json
import os
import pickle
import subprocess
import sys
import time
from io import BytesIO
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from shapes import *  # noqa: E402,F401,F403  (Mesh, Cells, lift, propose, pool, prep, pieces, to_tris, K2, np)
from wide import cloud, draw, cameras  # noqa: E402
from scipy import ndimage  # noqa: E402

WORDS = ['bed', 'mattress', 'chair', 'office chair', 'desk', 'table', 'cabinet', 'dresser', 'bookshelf', 'shelf', 'rack',
         'plastic drawers', 'box', 'basket', 'suitcase', 'bag', 'trash can', 'pile of clothes', 'electric fan', 'bench',
         'bathtub', 'window', 'door', 'curtain']
SEND = 1200          # size of a view sent to be outlined
PER_CALL = 10        # views per GPU call (~40 views: 4 GPUs at once, warmed by stage2_job)
BOX_VIEWS = 5        # views per box-finding container
HOW = {}             # how the boxes were found (for the report)


def say(*a):
    print(*a, flush=True)


def run_recut(W, src, out_p, out_g, rules=''):
    r = subprocess.run([sys.executable, str(HERE / 'recut.py'), str(W), str(out_p), str(out_g)] + ([rules] if rules else []),
                       env={**os.environ, 'PIECES_JSON': str(src), 'PYTHONUTF8': '1'}, capture_output=True, text=True, encoding='utf8')
    if r.returncode:
        raise RuntimeError(r.stderr[-1500:])
    return r.stdout


def iou(a, b):
    w = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    A = lambda x: (x[2] - x[0]) * (x[3] - x[1])
    return w / (A(a) + A(b) - w + 1e-9)


def point(ok, b):
    """a spot on something that is not floor or wall, well inside the thing, near the middle of the box"""
    x0, y0, x1, y1 = [int(np.clip(v * 800, 0, 800)) for v in b]
    w = ok[y0:y1, x0:x1]
    if w.sum() < 150:
        return None
    d = np.minimum(ndimage.distance_transform_edt(w), 12)
    ys, xs = np.mgrid[0:w.shape[0], 0:w.shape[1]]
    c = d / 12 - .8 * np.hypot(ys / w.shape[0] - .5, xs / w.shape[1] - .5)
    c[~w] = -9
    j = np.unravel_index(c.argmax(), c.shape)
    return [(j[1] + x0) * SEND / 800, (j[0] + y0) * SEND / 800]


def prompts(C, l0, views, boxes):
    """per view: one prompt per found box and one per piece of the shape step"""
    J, P, names = {}, {}, {}
    for k, (img, t) in views.items():
        ok = (t >= 0) & np.where(t >= 0, C.cand[np.maximum(t, 0)], False)
        L = np.where(t >= 0, l0[np.maximum(t, 0)], -1)
        pr = []
        for a, s, b in sorted(boxes.get(k, []), key=lambda x: -x[1]):
            b = list(np.clip(b, 0, 1))
            if (b[2] - b[0]) * (b[3] - b[1]) > .5 or any(iou(b, q[0]) > .85 for q in pr):
                continue
            pt = point(ok, b)
            if pt:
                pr.append((b, pt, ('box', a, s)))
        for p in np.unique(L[L >= 0]):
            z = L == p
            if z.sum() < 1500:
                continue
            ys, xs = np.where(z)
            b = [np.percentile(xs, 1) / 800, np.percentile(ys, 1) / 800, np.percentile(xs, 99) / 800, np.percentile(ys, 99) / 800]
            pt = point(z, b)
            if pt:
                pr.append((b, pt, ('piece', int(p), 1.)))
        if not pr:
            continue
        P[k] = {i: {'box': [v * SEND for v in q[0]], 'point': q[1], 'neg': []} for i, q in enumerate(pr)}
        names[k] = [q[2] for q in pr]
        f = BytesIO()
        Image.fromarray(img).resize((SEND, SEND), Image.LANCZOS).save(f, 'JPEG', quality=90)
        J[k] = f.getvalue()
    return J, P, names


def find_boxes(views):
    """Grounding DINO boxes per view. With DINO_FN (a Modal function id: dino_boxes) the views are shared over several
    containers at once (same model, same answers, a fraction of the time); else here, one after another."""
    jpgs = {}
    for k, (img, _) in views.items():
        f = BytesIO()
        Image.fromarray(img).save(f, 'JPEG', quality=92)   # (as the settings were found: on the saved pictures)
        jpgs[k] = f.getvalue()
    fn_id = os.environ.get('DINO_FN')
    if fn_id:
        try:
            import modal
            fn = modal.Function.from_id(fn_id)
            K = sorted(jpgs)
            calls = [fn.spawn([(k, jpgs[k]) for k in K[i:i + BOX_VIEWS]], WORDS, .15) for i in range(0, len(K), BOX_VIEWS)]
            boxes = {}
            for c in calls:
                boxes.update({int(k): v for k, v in c.get(timeout=240).items()})
            HOW['boxContainers'] = len(calls)
            return boxes
        except Exception as exc:  # noqa: BLE001 - here instead
            say('shared box finding failed, here instead:', str(exc)[-300:])
            HOW['boxesError'] = str(exc)[-200:]
    import dino
    boxes = {}
    for k, b in jpgs.items():
        r, _ = dino.ask(Image.open(BytesIO(b)), WORDS, .15)
        boxes[k] = [(a, round(s, 3), b_.round(4).tolist()) for a, s, b_ in r]
    return boxes


def outline(J, P):
    """SAM 2 on the GPU (outline_photos), the views split over parallel calls"""
    import modal
    fn = modal.Function.from_name(os.environ.get('OUTLINE_APP') or os.environ.get('SCANSPACE_APP_NAME') or 'scanspace-da3', 'outline_photos')
    K = sorted(J)
    n = max(1, -(-len(K) // PER_CALL))
    calls = [fn.spawn(({k: J[k] for k in h}, {k: P[k] for k in h})) for h in (K[i::n] for i in range(n))]
    return [c.get(timeout=280) for c in calls]


def masks_of(R, names):
    import cv2
    U = lambda t: np.unpackbits(np.frombuffer(t[1], np.uint8), count=t[0][0] * t[0][1]).reshape(t[0])
    f = lambda a: cv2.resize(a, (400, 400), interpolation=cv2.INTER_AREA if a.shape[0] > 400 else cv2.INTER_LINEAR)
    out = {}
    for m_, a in R:
        for (k, i), t in m_.items():
            out.setdefault(k, []).append((names[k][i], f(U(t) * 255) > 127))
        for k, ts in a.items():
            out.setdefault(k, []).extend((('auto', 0, 0), f(U(t) * 255) > 127) for t in ts)
    return out


def rect(P2):
    best = None
    for a in np.arange(0, np.pi / 2, np.pi / 180):
        u = P2 @ [np.cos(a), -np.sin(a)]
        v = P2 @ [np.sin(a), np.cos(a)]
        u0, u1 = np.percentile(u, [.5, 99.5])
        v0, v1 = np.percentile(v, [.5, 99.5])
        A = (u1 - u0) * (v1 - v0)
        if best is None or A < best[0]:
            best = (A, a, u0, u1, v0, v1)
    return best


def write(m, l, base):
    """the new pieces in the shape step's pieces.json format (ids of its pieces kept where one is mostly the same)"""
    cur = m.info['pieces']
    l0 = m.labels()
    used = set()
    N = []
    for k in sorted(np.unique(l[l >= 0]), key=lambda k: -m.A[l == k].sum()):
        z = l == k
        w = np.bincount(l0[z] + 1, m.A[z], len(cur) + 1)[1:]
        P = m.X[z].reshape(-1, 3)
        R = rect(P[::max(1, len(P) // 5000)][:, [0, 2]])
        a = R[1]
        cx, cz = (R[2] + R[3]) / 2, (R[4] + R[5]) / 2
        x, zz = cx * np.cos(a) + cz * np.sin(a), -cx * np.sin(a) + cz * np.cos(a)
        j = int(w.argmax()) if len(w) and w.max() > .2 * m.A[z].sum() else -1
        new = j < 0 or cur[j]['id'] in used or '-c' in cur[j]['id'] or cur[j]['id'].endswith('-b')
        src = cur[j] if not new else {}
        if not new:
            used.add(cur[j]['id'])
        N.append({**{q: v for q, v in src.items() if q not in ('kind', 'closed', 'shape', 'from', 'done')},
                  'tris': m.T[z][:, :4].tolist(), 'underTris': [], 'looseTris': [],
                  'scanOrigin': {**src.get('scanOrigin', {}), 'x': float(x), 'z': float(zz), 'rotation': float(a)},
                  'dimensions': {**src.get('dimensions', {}), 'width': float(R[3] - R[2]), 'depth': float(R[5] - R[4]),
                                 'height': float(np.percentile(P[:, 1], 99.8))}})
    return N


def main(W):
    W = Path(W)
    t0 = time.time()
    times = {}
    shape = W / 'pieces_shape.json'
    if not shape.exists():
        (W / 'pieces.json').replace(shape)
    # the shape step's pieces with the table rule (their kinds tell a table from what stands at it)
    say(run_recut(W, shape, W / 'pieces_r.json', W / 'regroup_shape.json').splitlines()[:3])
    m = Mesh(W, 'pieces_r.json')
    C = Cells(m)
    l0 = m.labels()
    times['load'] = round(time.time() - t0, 1)
    t = time.time()
    cl = cloud(m)
    views = {}
    for e, f in cameras(m):
        img, tv = draw(m, cl, e, f)
        if (tv >= 0).mean() >= .35:
            views[len(views)] = (img, tv.astype(np.int32))
    del cl
    times['views'] = round(time.time() - t, 1)
    say(f'{len(views)} wide views, {times["views"]} s')
    cache = os.environ.get('RECOG_OUTLINES')
    if cache and Path(cache).exists():
        R, P, names = pickle.load(open(cache, 'rb'))
    else:
        t = time.time()
        boxes = find_boxes(views)
        times['boxes'] = round(time.time() - t, 1)
        say(f'{sum(map(len, boxes.values()))} boxes, {times["boxes"]} s')
        J, P, names = prompts(C, l0, views, boxes)
        t = time.time()
        R = outline(J, P)
        times['outlines'] = round(time.time() - t, 1)
        say(f'{len(J)} views outlined, {sum(map(len, P.values()))} prompts, {times["outlines"]} s')
        if cache:
            pickle.dump((R, P, names), open(cache, 'wb'))
    t = time.time()
    masks = masks_of(R, names)
    X, F, seen, _ = lift(m, C, masks, {k: v[1] for k, v in views.items()})
    Q_ = propose(C, X, F, seen, log=say)
    L = prep(m, C, pool(m, C, X, F, seen, Q_))
    l = to_tris(m, C, pieces(m, C, L))
    times['shapes'] = round(time.time() - t, 1)
    # bits the app never draws stay undrawn; floor and wall hidden with a piece (and its undrawn bits) go to the nearest
    base = json.load(open(shape))
    key = {tuple(q): j for j, q in enumerate(m.T[:, :4].tolist())}
    J_ = lambda T: np.array([key[tuple(q)] for q in T if tuple(q) in key], int)
    loose = np.zeros(len(l), bool)
    under = np.zeros(len(l), bool)
    for p in base['pieces']:
        loose[J_(p['looseTris'])] = 1
        under[J_(p['underTris'])] = 1
    loose[J_(base['trimmed'])] = 1
    l[loose] = -1
    under &= (l < 0) & ~loose
    N = write(m, l, base)
    lab = m.labels(N)
    from scipy.spatial import cKDTree
    tree = cKDTree(m.c[lab >= 0])
    own = lab[lab >= 0]
    for name, mask in (('underTris', under), ('looseTris', loose)):
        j = np.where(mask)[0]
        d, i = tree.query(m.c[j])
        o = np.where(d < .35, own[i], -1)
        for k, p in enumerate(N):
            p[name] = m.T[j[o == k]][:, :4].tolist()
        if name == 'looseTris':
            base['trimmed'] = m.T[j[o < 0]][:, :4].tolist()
    for k, p in enumerate(N):
        p['id'] = f"scan-{k}-{round(p['scanOrigin']['x'] * 100)}-{round(p['scanOrigin']['z'] * 100)}"
    base['pieces'] = N
    json.dump(base, open(W / 'pieces_0.json', 'w'))
    # the table rule, flat floor bits out, open shapes kept as scanned
    say(run_recut(W, W / 'pieces_0.json', W / 'pieces.json', W / 'regroup_new.json', '234'))
    P_ = json.load(open(W / 'pieces.json'))['pieces']
    g = json.load(open(W / 'regroup_new.json'))
    for p in P_:
        g['pieces'][p['id']]['under'] = p.get('underTris', [])
        g['pieces'][p['id']].pop('from', None)
    g['replace'] = True
    g['hide'] = [q for p in P_ for q in p.get('looseTris', [])] + base['trimmed']
    json.dump(g, open(W / 'regroup_new.json', 'w'))
    times['total'] = round(time.time() - t0, 1)
    times['pieces'] = len(P_)
    times.update(HOW)
    json.dump(times, open(W / 'recognize_times.json', 'w'))
    say(f'recognize: {len(P_)} pieces (shape step {len(m.info["pieces"])}) {json.dumps(times)}')
    return times


if __name__ == '__main__':
    main(sys.argv[1])
