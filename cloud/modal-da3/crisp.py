"""What the crisp furniture (cloud/splat-test/train_furniture.py) is learnt from: a scan's photos as the phone took them,
their cameras, and the depths measured in them, as one zip. Made by the worker while it has all of it at hand."""
import io
import json
import struct
import zipfile

import numpy as np

from harmonize_depths import read_scr

ROWS, COLS = 256, 192      # the depths, for every photo alike (a wide photo's are squeezed: the training counts with that)


def photo_bytes(raw):
    _, _, n = struct.unpack('<III', raw[:12])
    return [raw[12 + n + int(k['jpegOffset']):12 + n + int(k['jpegOffset']) + int(k['jpegLength'])]
            for k in json.loads(raw[12:12 + n]).get('keyframes') or []]


def resample(depth):
    h, w = depth.shape
    return depth[((np.arange(ROWS) + 0.5) * h / ROWS).astype(int)][:, ((np.arange(COLS) + 0.5) * w / COLS).astype(int)]


def pack_inputs(raw, geo, flat, offsets, dims, geo_indices, manifest):
    """flat, offsets, dims: the photos' depths (key photos, then the shape photos in geo_indices order), as the mesh was made from."""
    _, _, n = struct.unpack('<III', raw[:12])
    head = json.loads(raw[12:12 + n])
    lift = float(manifest.get('floorLift') or 0)      # (the floor as the mesh step found it: cameras in the same room as the mesh)
    photos = [(f'kf_{i}.jpg', c, j) for i, (c, j) in enumerate(zip(read_scr(raw), photo_bytes(raw)))]
    if geo:
        cams, jpgs = read_scr(geo), photo_bytes(geo)
        photos += [(f'geo_{i}.jpg', cams[i], jpgs[i]) for i in geo_indices]
    photos = photos[:len(dims)]
    frames, depths = [], np.zeros((len(photos), ROWS, COLS), np.float16)
    for i, (name, c, _) in enumerate(photos):
        w, h = dims[i]
        depths[i] = resample(flat[offsets[i]:offsets[i] + w * h].reshape(h, w))
        c2w = c['c2w'].copy()
        c2w[1, 3] -= lift
        K = c['K']
        frames.append({'file': name, 'c2w': c2w.tolist(), 'K': [K[0, 0], K[1, 1], K[0, 2], K[1, 2]], 'w': c['size'][0], 'h': c['size'][1]})
    fit = manifest.get('roomFit') or {}
    outline = [[float(p['x']), float(p['z'])] for p in fit.get('floorPolygon') or []] or [
        [float(p[0]) - float(head.get('minX') or 0), float(p[1]) - float(head.get('minZ') or 0)] for p in head.get('polygon') or []]
    room = {'outline': outline, 'ceiling': float(fit.get('ceilingHeight') or head.get('ceilingHeight') or 2.5)}
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w', zipfile.ZIP_STORED) as z:
        z.writestr('cameras.json', json.dumps({'frames': frames, 'roomOffset': [0, 0, 0], 'room': room}))
        b = io.BytesIO()
        np.save(b, depths)
        z.writestr('depths.npy', b.getvalue())
        for name, _, jpg in photos:
            z.writestr(f'images/{name}', jpg)
    return out.getvalue()
