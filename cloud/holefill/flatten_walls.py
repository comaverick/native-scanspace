"""Lay the scanned walls, floor and ceiling flat onto their planes.

Depth from photos puts a plain wall a centimetre or two in front of or behind where it really is, differently for each
photo, so the scanned wall is a set of slightly offset plates with ragged outlines, and a flat hole patch beside them
shows an edge. Here every scanned point that lies close to one of the room's planes (the floor, the ceiling and the
walls of the fitted outline), on a part that faces along it, is moved onto that plane. Its photo colour stays. What
stands out more than SNAP (a door frame, a window recess, a skirting board's top, a shelf) is left as it was, and so is
every furniture piece.

usage: flatten_walls.py <scan dir> <pieces.json from dump_pieces.mjs> [out mesh.bin, default: rewrite <scan>/mesh.bin]
"""
import json, struct, sys, time
from pathlib import Path
import numpy as np

t0 = time.time()
scan = Path(sys.argv[1]); info = json.loads(Path(sys.argv[2]).read_text())
out = Path(sys.argv[3]) if len(sys.argv) > 3 else scan / 'mesh.bin'
SNAP = 0.035    # m: a point this close to a plane, on a part facing along it, goes onto the plane
FACING = 0.8    # |cos| between the part's normal and the plane's

preview = json.loads((scan / 'room-preview.json').read_text())
man = preview['metadata']['scanMesh']
fit = man.get('roomFit') or {}
poly = np.array([[p['x'], p['z']] for p in (fit.get('floorPolygon') or preview['metadata']['floorPolygon'])])
ceil_h = float(fit.get('ceilingHeight') or preview.get('ceiling_height_m') or 2.6)
raw = bytearray((scan / 'mesh.bin').read_bytes())
_, ver, nv, ni = struct.unpack('<4I', raw[:16])
fpv = 11 if ver == 2 else 8
V = np.frombuffer(raw, np.float32, nv * fpv, 16).reshape(nv, fpv).copy()
I = np.frombuffer(raw, np.uint16, ni, 16 + nv * fpv * 4).astype(np.int64)
kfs = man['keyframes']
tris = [I[k['indexOffset']:k['indexOffset'] + k['indexCount']].reshape(-1, 3) + k['vertexOffset'] for k in kfs]
T = np.concatenate(tris)
start = np.cumsum([0] + [len(t) for t in tris])
lookup = {}
for ci, k in enumerate(kfs):
    for j, (a, b, c) in enumerate(tris[ci] - k['vertexOffset']): lookup[(ci, a, b, c)] = start[ci] + j
in_piece = np.zeros(len(T), bool)
for p in info['pieces']:
    for q in p.get('tris', []):
        g = lookup.get(tuple(int(x) for x in q))
        if g is not None: in_piece[g] = True
A, B, C = V[T[:, 0], :3], V[T[:, 1], :3], V[T[:, 2], :3]
nrm = np.cross(B - A, C - A); nrm /= np.linalg.norm(nrm, axis=1, keepdims=True) + 1e-12
ctr = (A + B + C) / 3

# the room's planes, as patch_holes.py finds them (the patches lie on the same ones)
planes = []
up = np.abs(nrm[:, 1]) > 0.9
fl = up & (np.abs(ctr[:, 1]) < 0.15)
floor_y = float(np.median(ctr[fl, 1])) if fl.any() else 0.0
ce = up & (ctr[:, 1] > ceil_h - 0.3)
ceil_y = float(np.median(ctr[ce, 1])) if ce.sum() > 100 else ceil_h
planes.append((np.array([0, floor_y, 0.]), np.array([0, 1, 0.])))
planes.append((np.array([0, ceil_y, 0.]), np.array([0, -1, 0.])))
for i in range(len(poly)):
    a, b = poly[i], poly[(i + 1) % len(poly)]
    L = np.linalg.norm(b - a); e = (b - a) / L
    n_in = np.array([-e[1], e[0]])
    if np.dot(poly.mean(0) - a, n_in) < 0: n_in = -n_in
    d = (ctr[:, 0] - a[0]) * n_in[0] + (ctr[:, 2] - a[1]) * n_in[1]
    along = (ctr[:, 0] - a[0]) * e[0] + (ctr[:, 2] - a[1]) * e[1]
    near = (np.abs(nrm[:, 0] * n_in[0] + nrm[:, 2] * n_in[1]) > 0.85) & (np.abs(d) < 0.25) & (along > 0) & (along < L)
    off = float(np.median(d[near])) if near.sum() > 50 else 0.0
    n3 = np.array([n_in[0], 0, n_in[1]])
    planes.append((np.array([a[0], 0, a[1]]) + n3 * off, n3, a, e, L))

# a vertex moves onto a plane if every triangle it is in faces along that plane, sits close to it and is no furniture
moved = np.zeros(nv, bool)
total = 0
for P in planes:
    o, n = P[0], P[1]
    d_t = (ctr - o) @ n
    ok_t = (np.abs(nrm @ n) > FACING) & (np.abs(d_t) < SNAP + 0.02) & ~in_piece
    if len(P) > 2:   # a wall: only along its own stretch of the outline
        a, e, L = P[2], P[3], P[4]
        along = (ctr[:, 0] - a[0]) * e[0] + (ctr[:, 2] - a[1]) * e[1]
        ok_t &= (along > -0.05) & (along < L + 0.05)
    bad = np.zeros(nv, bool); good = np.zeros(nv, bool)
    for k in range(3):
        good[T[ok_t, k]] = True; bad[T[~ok_t, k]] = True
    d_v = (V[:, :3] - o) @ n
    sel = good & ~bad & (np.abs(d_v) < SNAP) & ~moved
    V[sel, :3] -= d_v[sel, None] * n[None]
    moved |= sel; total += int(sel.sum())
raw[16:16 + nv * fpv * 4] = V.astype(np.float32).tobytes()
out.write_bytes(bytes(raw))
print('moved', total, 'of', nv, 'vertices onto the room planes', round(time.time() - t0, 1), 's')
