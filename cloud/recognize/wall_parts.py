"""What each spot of a photo shows (wall, door, window, curtain, picture ...): UperNet ConvNeXt-small trained on ADE20K
(openmmlab/upernet-convnext-small, MIT licence), on a few CPU cores, ~3 s a photo. For wall_openings.mjs."""
import json, os, sys, time
from io import BytesIO

MODEL = 'openmmlab/upernet-convnext-small'
SIDE = 512          # the photo's short side as the model sees it; answers come at a quarter of it
_kept = {}


def model():
    import torch
    from transformers import AutoImageProcessor, UperNetForSemanticSegmentation

    if not _kept:
        torch.set_num_threads(int(os.environ.get('PARTS_THREADS') or 4))
        _kept['prep'] = AutoImageProcessor.from_pretrained(MODEL)
        _kept['net'] = UperNetForSemanticSegmentation.from_pretrained(MODEL).eval()
    return _kept['prep'], _kept['net']


def parts(jpegs):
    """[(w, h, what each spot is (bytes), how sure (bytes))] of the photos, and the names of what there is."""
    import torch
    from PIL import Image

    prep, net = model()
    out = []
    for jpeg in jpegs:
        im = Image.open(BytesIO(jpeg)).convert('RGB')
        s = SIDE / min(im.size)
        im = im.resize((round(im.width * s), round(im.height * s)), Image.BILINEAR)
        with torch.inference_mode():
            p = net(**prep(images=im, return_tensors='pt', do_resize=False)).logits[0].softmax(0)
            sure, what = torch.nn.functional.interpolate(p[None], size=(im.height // 4, im.width // 4), mode='bilinear')[0].max(0)
        out.append((im.width // 4, im.height // 4, what.numpy().astype('uint8').tobytes(), (sure.numpy() * 255).astype('uint8').tobytes()))
    return out, {int(k): v for k, v in net.config.id2label.items()}


def small(path):
    """The photo as it is sent: no larger than the model looks at."""
    from PIL import Image

    im = Image.open(path).convert('RGB')
    s = min(1, SIDE / min(im.size))
    b = BytesIO()
    im.resize((round(im.width * s), round(im.height * s)), Image.LANCZOS).save(b, 'JPEG', quality=88)
    return b.getvalue()


def label(scan, photos, out, ask, share=6):
    """Labels `photos` (names in `scan`) in groups of `share`, each a call of `ask(jpegs)`, into labels.json + labels.bin."""
    photos = [p for p in photos if os.path.exists(os.path.join(scan, p))]
    groups = [photos[i:i + share] for i in range(0, len(photos), share)]
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max(1, len(groups))) as pool:
        found = list(pool.map(lambda g: ask([small(os.path.join(scan, p)) for p in g]), groups))
    at, index, names = 0, {}, {}
    with open(os.path.splitext(out)[0] + '.bin', 'wb') as f:
        for group, (answers, names) in zip(groups, found):
            for p, (w, h, what, sure) in zip(group, answers):
                index[p] = {'w': w, 'h': h, 'at': at}
                f.write(what); f.write(sure)
                at += len(what) + len(sure)
    with open(out, 'w') as f:
        json.dump({'names': {str(k): v for k, v in names.items()}, 'photos': index}, f)
    return len(photos)


if __name__ == '__main__':
    # wall_parts.py <scan dir> <photos.json> <labels.json>; PARTS_FN: a Modal function (its id) that runs parts()
    t0 = time.time()
    scan, wanted, out = sys.argv[1:4]
    ask = parts
    if os.environ.get('PARTS_FN'):
        import modal
        ask = modal.Function.from_id(os.environ['PARTS_FN']).remote
    n = label(scan, json.load(open(wanted)), out, ask)
    print(f'{n} photos labelled in {time.time() - t0:.0f} s')
