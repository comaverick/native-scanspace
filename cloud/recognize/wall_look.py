"""What is on each wall that a painter would leave as it is, also what looks like wall to a photo's labels: a flat door in
the wall's own colour, built-in cabinets, shelves in the wall, pipes. Each wall is drawn straight on from the scan and shown
with its photos to a vision model (Qwen3.5-9B, Apache-2.0 licence, on a GPU); pipes are found by their shape and only
confirmed by it, and each door and cabinet is asked about once more in the photos themselves. Switches and sockets, too small in
that picture, are looked for in the photos and put on the wall from there. For wall_openings.mjs, which
makes the list of it.
usage: wall_look.py <scan dir> <flat.json of wall_openings.mjs> <wall_look.json>     LOOK_FN: a Modal function (its id) that runs answer()"""
import json, os, re, sys, time
from io import BytesIO

import numpy as np

MODEL = os.environ.get('LOOK_MODEL') or 'Qwen/Qwen3.5-9B'
KINDS = ('door', 'cabinet', 'shelf niche', 'window', 'curtain', 'air conditioner', 'television', 'picture', 'ornament', 'switch or socket')
WALL_WORDS = (
    'Picture 1 shows one wall of a room straight on, put together from the photos of a phone scan, so it has seams and patches of light. '
    'Black areas were not seen (furniture stood there): never put a box on those. The other pictures are photos of parts of this wall, to look closer.\n'
    'The wall is going to be repainted. Find everything on it that a painter would leave unpainted because it is not plain wall:\n'
    '- door: also a flat one in the same colour as the wall (look for its frame, a knob, a lock, the long straight gaps round it)\n'
    '- cabinet: built-in cabinets or wardrobes whose doors fill part of the wall or all of it (look for rows of panels with gaps, knobs and hinges)\n'
    '- shelf niche: an open recess with shelves or things in it\n'
    '- window, curtain, air conditioner, television, picture, ornament, switch or socket\n'
    'Stains, patches of light, seams of the photos and shadows are plain wall. Give the boxes in picture 1 only. '
    'Answer only with a JSON list, [] if there is nothing: [{"label": "...", "bbox_2d": [x1, y1, x2, y2]}]. Labels: ' + ', '.join(KINDS) + '.')
STRIP_WORDS = (
    'These are photos of a room, cut out round one spot of a wall. Between the two red marks something narrow may run up and down along the wall or in its corner. '
    'What is it? pipe (a water or drain pipe, or a cable duct), corner (only the corner of two walls, or plain wall), '
    'frame (of a door or window), curtain, furniture or other. Answer only with JSON: {"what": "..."}')
STRIP_CHOICE = ('pipe', 'corner', 'frame', 'curtain', 'furniture', 'other')
ROUND_WORDS = (
    'Picture 1 shows part of a wall of a room straight on, put together from the photos of a phone scan (black was not seen); '
    'the other pictures are photos of the same place. The red line goes round one part of the wall. What is inside it?\n'
    '- door: a door in the wall, also a flat one in the same colour as the wall (look for a knob, a lock, a frame, long straight gaps)\n'
    '- cabinet: doors or panels of a built-in cabinet or wardrobe (look for gaps between panels, knobs, hinges)\n'
    '- furniture: something movable that stands before the wall (a desk, a shelf, a wardrobe, boxes)\n'
    '- wall: plain wall, also with stains, shadows, patches of light or of other paint, or with a few things hung on it\n'
    'Answer only with JSON: {"what": "..."}')
ROUND_CHOICE = ('door', 'cabinet', 'furniture', 'wall')
SMALL_WORDS = (
    'This is a photo of part of a room\'s wall that is going to be repainted. Find every light switch, touch switch, power socket or other small '
    'plate fixed to the wall itself, also a dark one on a dark wall. Leave out door knobs and locks, chargers, power strips that lie on furniture, and marks or stains. '
    'Answer only with a JSON list, [] if there is none: [{"label": "...", "bbox_2d": [x1, y1, x2, y2]}]. Labels: switch, socket.')
PLATE_WORDS = (
    'A photo of a spot in a room. What is inside the red box?\n'
    '- switch: a light switch or touch switch on the wall\n- socket: a power socket or another plate on the wall\n'
    '- knob: a door knob, handle or lock\n- device: something that lies or stands on furniture or hangs on a cable\n- wall: plain wall, a mark, a stain, a shadow\n- other\n'
    'Answer only with JSON: {"what": "..."}')
PLATE_CHOICE = ('switch', 'socket', 'knob', 'device', 'wall', 'other')
SURE_PLATE = .65    # (8 rooms: switches .68 and more, sockets .97; marks and stains to .6)
PLATE = (.04, .4)    # a switch or socket is so large (m)
PLATE_LONG = .07    # ... its longer side: smaller ones were bolts
PLATE_HIGH = 2.1     # and lies no higher; the photos are looked through up to there
SURE_PIPE, SURE_DOOR = .8, .35      # how sure the model must be (8 rooms: pipes .93 and more, other strips to .57; doors and
                                    # cabinets .43 and more, plain wall and furniture to .26)
FLUSH = .25          # a door or built-in cabinet lies no farther (m) than this off its wall
SEEN = .55           # and so much of it was seen, not hidden by furniture
JOINED = .12         # a cabinet's panels and doors lie no farther (m) apart
FILLED = .65         # panels that fill so much of the box round them are one cabinet
PIPE_HUE, PIPE_TONE, PIPE_EVEN, ONE_COLOUR = .05, .4, .3, .07      # how unlike the wall beside it a pipe is, at least (see differs);
                                                                   # even: loose, the photos' light differs along it, and the model decides
_kept = {}


def answer(questions):
    """The model's answers to [(jpegs, text, most tokens)]; with a list of words for the most tokens, how likely each one is:
    {word: 0..1} (it would else explain itself at length)."""
    import torch
    from PIL import Image
    from transformers import AutoModelForImageTextToText, AutoProcessor

    if not _kept:
        _kept['prep'] = AutoProcessor.from_pretrained(MODEL)
        _kept['net'] = AutoModelForImageTextToText.from_pretrained(MODEL, dtype=torch.bfloat16, device_map='cuda').eval()
    prep, net = _kept['prep'], _kept['net']
    out = []
    for jpegs, text, most in questions:
        images = [Image.open(BytesIO(j)).convert('RGB') for j in jpegs]
        content = [{'type': 'image'} for _ in images] + [{'type': 'text', 'text': text}]
        said = prep.apply_chat_template([{'role': 'user', 'content': content}], tokenize=False, add_generation_prompt=True, enable_thinking=False)
        words = None if isinstance(most, int) else list(most)
        x = prep(text=[said + ('{"what": "' if words else '')], images=images, return_tensors='pt').to('cuda')
        with torch.inference_mode():
            if words:
                first = [prep.tokenizer.encode(w, add_special_tokens=False)[0] for w in words]
                odds = torch.softmax(net(**x).logits[0, -1].float()[first], 0).tolist()
                out.append({w: round(p, 3) for w, p in zip(words, odds)})
                continue
            y = net.generate(**x, max_new_tokens=most, do_sample=False)
        out.append(prep.batch_decode(y[:, x['input_ids'].shape[1]:], skip_special_tokens=True)[0])
    return out


def boxes(text):
    """[(label, x1, y1, x2, y2)] (0..1000) of an answer; what was cut off at the end is left out."""
    out = []
    for one in re.findall(r'\{[^{}]*\}', text.split('</think>')[-1]):
        label, box = re.search(r'"label"\s*:\s*"([^"]+)"', one), re.search(r'"bbox_2d"\s*:\s*\[([^\]]*)\]', one)
        at = [min(1000., float(v)) for v in re.findall(r'[\d.]+', box[1])] if box else []
        if label and len(at) == 4: out.append((label[1].strip().lower(), *at))
    return out


class Walls:
    """The walls straight on (wall_openings.mjs flat): `front` how far (m) before the wall's line (rows from the floor up, nan: not
    seen), `photo` which one shows it, `uv` where in it."""

    def __init__(self, scan, path):
        self.scan, about = scan, json.load(open(path))
        self.cell, self.height, self.files, self.frames = about['cell'], about['height'], about['files'], about['frames']
        raw, at, self.walls, self._photos = open(os.path.splitext(path)[0] + '.bin', 'rb').read(), 0, [], {}
        for w, h in about['walls']:
            front = np.frombuffer(raw, np.float32, w * h, at).reshape(h, w).copy(); at += w * h * 4
            shown = np.frombuffer(raw, np.float32, w * h * 3, at).reshape(h, w, 3); at += w * h * 12
            front[front < -5] = np.nan
            self.walls.append((front, shown[..., 0].astype(int), shown[..., 1:]))

    def photo(self, n):
        """Photo `n` as pixels, None when it is not there."""
        from PIL import Image

        name = self.files[n] if n >= 0 else ''
        if name not in self._photos:
            path = os.path.join(self.scan, name)
            self._photos[name] = np.asarray(Image.open(path).convert('RGB')) if name and os.path.exists(path) else None
        return self._photos[name]

    def colours(self, i):
        """Wall `i` in the photos' colours (rows from the floor up), black where nothing was seen."""
        front, photo, uv = self.walls[i]
        out = np.zeros((*front.shape, 3), np.uint8)
        for n in np.unique(photo[photo >= 0]):
            im = self.photo(n)
            if im is None: continue
            on = photo == n
            h, w = im.shape[:2]
            out[on] = im[np.clip((uv[on][:, 1] * h).astype(int), 0, h - 1), np.clip((uv[on][:, 0] * w).astype(int), 0, w - 1)]
        return out

    def shown_by(self, part, most):
        """The photos that show most of `part` (their numbers in a grid; one photo can have several numbers), best first."""
        count = {}
        for n, c in zip(*np.unique(part[part >= 0], return_counts=True)):
            if self.photo(n) is not None: count.setdefault(self.files[n], [0, n])[0] += int(c)
        return [n for c, n in sorted(count.values(), reverse=True)[:most]]


def jpeg(im, side, quality=90):
    from PIL import Image

    im = im if hasattr(im, 'save') else Image.fromarray(im)
    s = side / max(im.size)
    if s < 1: im = im.resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.LANCZOS)
    b = BytesIO()
    im.save(b, 'JPEG', quality=quality)
    return b.getvalue()


def picture(colours, line=None):
    """A wall's picture as it is shown: right side up, a dark wall made lighter, large enough to read; with a red `line` round
    (from, to, low, high) in cells, only what is near that."""
    from PIL import Image, ImageDraw

    if line:
        side = max(line[1] - line[0], line[3] - line[2]) // 3
        x, y = max(0, line[0] - side), max(0, line[2] - side)
        colours = colours[y:line[3] + side, x:line[1] + side]
        line = [line[0] - x, line[1] - x, line[2] - y, line[3] - y]

    seen = colours.any(2)
    usual = np.percentile(colours[seen].mean(1), 60) / 255 if seen.any() else .5
    lift = np.clip(np.log(.5) / np.log(np.clip(usual, .02, .9)), .45, 1)
    im = Image.fromarray((255 * (colours[::-1] / 255.) ** lift).astype(np.uint8))
    s = max(1, min(3, 1400 / im.width, 1100 / im.height))
    im = im.resize((int(im.width * s), int(im.height * s)), Image.LANCZOS)
    if line: ImageDraw.Draw(im).rectangle([int(v * s) for v in (line[0], colours.shape[0] - line[3], line[1], colours.shape[0] - line[2])], outline=(255, 0, 0), width=5)
    return jpeg(im, 1500, 92)


def strips(front, cell):
    """Where something narrow stands before the wall nearly all the way up, by its shape alone: [(from, to) in m]."""
    import warnings

    h, w = front.shape
    col, band = 2, max(1, round(.2 / cell))
    W, H = w // col, h // band
    if W < 12 or H < 5: return []
    with warnings.catch_warnings():
        warnings.simplefilter('ignore', RuntimeWarning)      # (columns nothing was seen in)
        at = np.nanmedian(front[:H * band, :W * col].reshape(H, band, W, col).transpose(0, 2, 1, 3).reshape(H, W, -1), 2)
        at[np.abs(at - np.nanmedian(at)) > .35] = np.nan      # (the next wall, or what is behind a window)
        reach = round(.5 / cell / col)
        usual = np.stack([np.nanmedian(at[:, max(0, c - reach):c + reach + 1], 1) for c in range(W)], 1)
    seen = ~np.isnan(at)
    out = np.where(seen, at - usual, 0)
    proud = seen & (out > .03) & (out < .3)
    on = (seen.sum(0) >= .45 * H) & (proud.sum(0) >= .6 * np.maximum(1, seen.sum(0)))
    runs, c = [], 0
    while c < W:
        if not on[c]: c += 1; continue
        d = c
        while d < W and (on[d] or (d + 1 < W and on[d + 1])): d += 1
        if .04 <= (d - c) * col * cell <= .3: runs.append((c * col * cell, d * col * cell))
        c = d + 1
    return runs


def differs(colours, front, a, b, cell):
    """How unlike the wall beside it a strip is (difference of hue, of the logarithm of light), and how much of it has one
    colour (0..1: things in a pile have many)."""
    i, j = int(a / cell), int(b / cell)
    m, side, band = max(1, (j - i) // 5), round(.2 / cell), round(.2 / cell)
    gap = round(.03 / cell)
    hues, tones, owns = [], [], []
    look = lambda part: None if part.any(2).sum() < .2 * part.shape[0] * part.shape[1] or not part.size else np.median(part[part.any(2)], 0) + 1
    for y in range(0, colours.shape[0] - band, band):
        own = look(colours[y:y + band, i + m:j - m])
        if own is not None: owns.append((*((own[[0, 2]] - own.mean()) / (own.mean() + 40)), np.log(own.mean() + 40) / 6))      # (in the dark hues are noise)
        for beside in (look(colours[y:y + band, max(0, i - gap - side):max(0, i - gap)]) if i > gap + 4 else None,
                       look(colours[y:y + band, j + gap:j + gap + side]) if j + gap + 4 < colours.shape[1] else None):
            if own is None or beside is None: continue
            hues.append(np.abs(own / own.sum() - beside / beside.sum()).sum()); tones.append(abs(np.log(own.mean() / beside.mean())))
            break
    if not hues: return 0., 0., 0.
    owns = np.array(owns)
    even = np.abs(owns - np.median(owns, 0)).max(1) < ONE_COLOUR
    return float(np.median(hues)), float(np.median(tones)), float(even.mean())


def close_up(walls, i, a, b, n):
    """Photo `n` cut out round the strip a..b (m) of wall `i`, red marks above and below it; None when it hardly shows it."""
    from PIL import Image, ImageDraw

    front, photo, uv = walls.walls[i]
    c = walls.cell
    part = np.zeros_like(photo, bool)
    part[:, int(a / c):int(b / c) + 1] = True
    same = np.array([f == walls.files[n] for f in walls.files] + [False])
    on = part & same[photo] & (photo >= 0)
    if on.sum() < 60: return None
    im = Image.fromarray(walls.photo(n))
    p = uv[on] * im.size
    lo, hi = np.percentile(p, 3, 0), np.percentile(p, 97, 0)
    side = max(hi - lo) * 1.35 + .1 * max(im.size)
    mid = (lo + hi) / 2
    box = [max(0, mid[0] - side / 2), max(0, mid[1] - side / 2), min(im.width, mid[0] + side / 2), min(im.height, mid[1] + side / 2)]
    d = ImageDraw.Draw(im)
    way = p[:, 1] if hi[1] - lo[1] >= hi[0] - lo[0] else p[:, 0]
    r = side * .018
    for q in (5, 95):
        near = p[np.abs(way - np.percentile(way, q)) <= max(4, .03 * side)]
        x, y = np.median(near, 0)
        d.ellipse((x - r, y - r, x + r, y + r), outline=(255, 0, 0), width=max(3, int(side * .006)))
    return jpeg(im.crop([int(v) for v in box]), 768)


def outlined(walls, i, box, n):
    """Photo `n` with a red line round `box` (from, to, low, high in m) of wall `i`; None when it hardly shows it."""
    from PIL import Image, ImageDraw

    _, photo, uv = walls.walls[i]
    c = walls.cell
    part = np.zeros_like(photo, bool)
    part[int(box[2] / c):int(np.ceil(box[3] / c)), int(box[0] / c):int(np.ceil(box[1] / c))] = True
    same = np.array([f == walls.files[n] for f in walls.files] + [False])
    on = part & same[photo] & (photo >= 0)
    if on.sum() < 400: return None
    im = Image.fromarray(walls.photo(n))
    p = uv[on] * im.size
    # the line round them: the farthest spot each way
    ways = np.linspace(0, 2 * np.pi, 48, endpoint=False)
    hull = []
    for a in ways:
        far = p @ [np.cos(a), np.sin(a)]
        q = p[far >= np.percentile(far, 99.7)].mean(0)
        if not hull or np.abs(q - hull[-1]).max() > 2: hull.append(q)
    if len(hull) < 3: return None
    d = ImageDraw.Draw(im)
    d.line([tuple(q) for q in hull + hull[:2]], fill=(255, 0, 0), width=max(4, max(im.size) // 220), joint='curve')
    return jpeg(im, 900)


def views(walls, i, most=10):
    """The photos wall `i` is made of up to PLATE_HIGH, each cut to its part of it: [(photo, (left, top, right, bottom))]."""
    _, photo, uv = walls.walls[i]
    photo = photo[:int(PLATE_HIGH / walls.cell)]
    out, left = [], .95 * (photo >= 0).sum()
    for n in walls.shown_by(photo, most):
        on = np.array([f == walls.files[n] for f in walls.files] + [False])[photo] & (photo >= 0)
        if left <= 0 or on.sum() * walls.cell ** 2 < .05: break
        left -= on.sum()
        h, w = walls.photo(n).shape[:2]
        p = uv[:photo.shape[0]][on] * (w, h)
        lo, hi = np.percentile(p, 1, 0), np.percentile(p, 99, 0)
        edge = 40 + .05 * (hi - lo)
        out.append((n, (*np.maximum(0, lo - edge).astype(int), *np.minimum((w, h), hi + edge).astype(int))))
    return out


def on_wall(walls, i, n, box):
    """Where on wall `i` a box (left, top, right, bottom) in photo `n` is: (from, to, low, high) in m; None when it is not on it."""
    front, photo, uv = walls.walls[i]
    h, w = walls.photo(n).shape[:2]
    y, x = np.nonzero(np.array([f == walls.files[n] for f in walls.files] + [False])[photo] & (photo >= 0))
    if len(x) < 200: return None
    p = uv[y, x] * (w, h)
    mid, half = np.array([box[0] + box[2], box[1] + box[3]]) / 2, max(box[2] - box[0], box[3] - box[1]) / 2
    off = np.abs(p - mid).max(1)
    near = np.argsort(off)[:400]
    if off[near[40]] > half + 6: return None
    # (so near the wall lies in the photo as if flat: a turn, a stretch and a shift)
    fit = np.linalg.lstsq(np.c_[p[near], np.ones(len(near))], np.c_[x[near], y[near]] + .5, rcond=None)[0]
    at = np.array([[a, b, 1] for a in (box[0], box[2]) for b in (box[1], box[3])]) @ fit
    lo, hi = np.maximum(0, at.min(0)), np.minimum(front.shape[::-1], at.max(0))
    if (hi - lo).min() * walls.cell < PLATE[0] or (hi - lo).max() * walls.cell > PLATE[1]: return None
    part = front[int(lo[1]):int(np.ceil(hi[1])), int(lo[0]):int(np.ceil(hi[0]))]
    if np.isnan(part).all() or abs(np.nanmedian(part) - np.nanmedian(front)) > FLUSH: return None
    return [float(v) * walls.cell for v in (lo[0], hi[0], lo[1], hi[1])]


def boxed(photo, box):
    """A photo cut out round a small box, with a red line round that."""
    from PIL import Image, ImageDraw

    im = Image.fromarray(photo)
    side = max(140, 2.2 * max(box[2] - box[0], box[3] - box[1]))
    x, y = (box[0] + box[2]) / 2, (box[1] + box[3]) / 2
    cut = [int(v) for v in (max(0, x - side), max(0, y - side), min(im.width, x + side), min(im.height, y + side))]
    im = im.crop(cut)
    s = max(1, 640 / max(im.size))
    im = im.resize((int(im.width * s), int(im.height * s)), Image.LANCZOS)
    line = [(box[0] - cut[0]) * s - 8, (box[1] - cut[1]) * s - 8, (box[2] - cut[0]) * s + 8, (box[3] - cut[1]) * s + 8]
    ImageDraw.Draw(im).rectangle(line, outline=(255, 0, 0), width=4)
    return jpeg(im, 640)


def joined(things):
    """The groups of cabinets (with the doors beside or under them) that are one: [[thing]]; a door by itself is a group."""
    near = lambda a, b: a['from'] < b['to'] + JOINED and b['from'] < a['to'] + JOINED and a['low'] < b['high'] + JOINED and b['low'] < a['high'] + JOINED
    left, groups = [t for t in things if t['label'] == 'cabinet'], []
    doors = [t for t in things if t['label'] == 'door']
    while left:
        group = [left.pop()]
        for one in group:
            for pool in (left, doors):
                for t in [t for t in pool if near(one, t)]:
                    pool.remove(t); group.append(t)
        groups.append(group)
    return groups + [[t] for t in doors]


def look(scan, flat, ask, share=3):
    """What is on each wall: {'frames', 'walls': [[{label, from, to, low, high}]]} in m along and up the walls."""
    from concurrent.futures import ThreadPoolExecutor

    walls = Walls(scan, flat)
    c = walls.cell
    said = []

    def ask_all(asked, must=True):
        """The answers, asked in `share` groups at once; None for a group that failed (all of them, where they `must` be had: an error)."""
        groups, failed = [g for g in (list(range(k, len(asked), share)) for k in range(share)) if g], []

        def group(g):
            try: return ask([asked[k] for k in g])
            except Exception as exc:  # noqa: BLE001 - the other walls' answers are still good
                failed.append(exc); print('no answer:', str(exc)[-200:], flush=True)
                return [None] * len(g)
        with ThreadPoolExecutor(max(1, len(groups))) as pool:
            got = dict(kv for g, r in zip(groups, pool.map(group, groups)) for kv in zip(g, r))
        if must and failed and len(failed) == len(groups): raise failed[0]
        return [got[k] for k in range(len(asked))]

    asked, about = [], []
    for i, (front, photo, _) in enumerate(walls.walls):
        colours = walls.colours(i)
        if colours.any(2).mean() < .05: continue
        photos = walls.shown_by(photo, int(np.clip(round(walls.frames[i]['length']), 3, 6)))
        asked.append(([picture(colours)] + [jpeg(walls.photo(n), 768) for n in photos], WALL_WORDS, 900)); about.append((i, None))
        for a, b in strips(front, c):
            hue, tone, even = differs(colours, front, a, b, c)
            # (a pipe in the wall's colour is painted with it)
            if (hue < PIPE_HUE and tone < PIPE_TONE) or even < PIPE_EVEN: continue
            part = photo[:, int(a / c):int(b / c) + 1]
            near = [p for p in (close_up(walls, i, a, b, n) for n in walls.shown_by(part, 2)) if p]
            if near: asked.append((near, STRIP_WORDS, STRIP_CHOICE)); about.append((i, (a, b)))
        for n, cut in views(walls, i):
            asked.append(([jpeg(walls.photo(n)[cut[1]:cut[3], cut[0]:cut[2]], 1100)], SMALL_WORDS, 300)); about.append((i, (n, cut)))
    out = [[] for _ in walls.walls]
    again, which, plates = [], [], []
    for (i, strip), answer_ in zip(about, ask_all(asked)):
        front, photo, _ = walls.walls[i]
        h, w = front.shape
        if answer_ is None: continue
        said.append({'wall': i, 'photo' if strip and isinstance(strip[1], tuple) else 'strip': strip and [np.array(v).tolist() for v in strip], 'answer': answer_})
        if strip and isinstance(strip[1], tuple):
            n, cut = strip
            for _, x1, y1, x2, y2 in boxes(answer_):
                x, y = sorted((x1, x2)), sorted((y1, y2))
                box = [cut[0] + v / 1000 * (cut[2] - cut[0]) if k % 2 == 0 else cut[1] + v / 1000 * (cut[3] - cut[1]) for k, v in enumerate((x[0], y[0], x[1], y[1]))]
                at = on_wall(walls, i, n, box)
                if at: again.append(([boxed(walls.photo(n), box)], PLATE_WORDS, PLATE_CHOICE)); which.append((i, [{'label': 'switch or socket', **dict(zip(('from', 'to', 'low', 'high'), at))}]))
            continue
        if strip:
            if answer_['pipe'] >= SURE_PIPE:
                rows = np.where((~np.isnan(front[:, int(strip[0] / c):int(strip[1] / c) + 1])).any(1))[0] * c
                out[i].append({'label': 'pipe', 'from': strip[0], 'to': strip[1], 'low': float(rows[0]), 'high': float(rows[-1]) + c})
            continue
        level = np.nanmedian(front)
        unsure = []
        for label, x1, y1, x2, y2 in boxes(answer_):
            x, y = sorted((x1 / 1000 * w, x2 / 1000 * w)), sorted((h - y1 / 1000 * h, h - y2 / 1000 * h))
            part = front[int(y[0]):int(np.ceil(y[1])), int(x[0]):int(np.ceil(x[1]))]
            if not part.size or np.isnan(part).all(): continue
            thing = {'label': label, 'from': x[0] * c, 'to': x[1] * c, 'low': y[0] * c, 'high': y[1] * c}
            if label not in ('door', 'cabinet'): out[i].append(thing)
            elif (~np.isnan(part)).mean() >= SEEN and abs(np.nanmedian(part) - level) < FLUSH: unsure.append(thing)
        for group in joined(unsure):
            box = [min(t['from'] for t in group), max(t['to'] for t in group), min(t['low'] for t in group), max(t['high'] for t in group)]
            grid = np.zeros((max(1, round((box[3] - box[2]) / .04)), max(1, round((box[1] - box[0]) / .04))), bool)
            for t in group: grid[round((t['low'] - box[2]) / .04):round((t['high'] - box[2]) / .04), round((t['from'] - box[0]) / .04):round((t['to'] - box[0]) / .04)] = True
            whole = [{'label': group[0]['label'] if len(group) == 1 else 'cabinet', 'from': box[0], 'to': box[1], 'low': box[2], 'high': box[3]}] if grid.mean() > FILLED else group
            part = photo[int(box[2] / c):int(np.ceil(box[3] / c)), int(box[0] / c):int(np.ceil(box[1] / c))]
            near = [p for p in (outlined(walls, i, box, n) for n in walls.shown_by(part, 3)) if p]
            line = [int(v / c) for v in box]
            again.append(([picture(walls.colours(i), line)] + near, ROUND_WORDS, ROUND_CHOICE)); which.append((i, whole))
    for (i, whole), answer_ in zip(which, ask_all(again, must=False)):
        if answer_ is None: continue
        said.append({'wall': i, 'round': whole, 'answer': answer_})
        if 'knob' in answer_:
            # (seen in two photos, or already in the first answer: once, as the surer look has it)
            large = max(whole[0]['to'] - whole[0]['from'], whole[0]['high'] - whole[0]['low']) >= PLATE_LONG
            if large and answer_['switch'] + answer_['socket'] >= SURE_PLATE: plates.append((answer_['switch'] + answer_['socket'], i, whole[0]))
        elif answer_['door'] + answer_['cabinet'] >= SURE_DOOR: out[i] += whole
    for _, i, plate in sorted(plates, key=lambda p: -p[0]):
        same = [o for o in out[i] if o['label'] == plate['label'] and abs(o['from'] + o['to'] - plate['from'] - plate['to']) < .3 and abs(o['low'] + o['high'] - plate['low'] - plate['high']) < .3]
        if any('close' in o for o in same): continue
        out[i] = [o for o in out[i] if o not in same] + [{**plate, 'close': True}]
    return {'frames': walls.frames, 'walls': [[{k: round(v, 3) if isinstance(v, float) else v for k, v in o.items()} for o in L] for L in out], 'said': said}


if __name__ == '__main__':
    t0 = time.time()
    scan, flat, out = sys.argv[1:4]
    ask = answer
    if os.environ.get('LOOK_FN'):
        import modal
        ask = modal.Function.from_id(os.environ['LOOK_FN']).remote
    found = look(scan, flat, ask)
    with open(out + '.new', 'w') as f: json.dump(found, f)
    os.replace(out + '.new', out)
    print(f"{sum(map(len, found['walls']))} things on {len(found['walls'])} walls in {time.time() - t0:.0f} s: " + ', '.join(o['label'] for L in found['walls'] for o in L))
