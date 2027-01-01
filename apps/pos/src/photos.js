import { useEffect, useReducer } from 'react';
import { shop } from './backend.js';

const SIDE = 720; // the longest side of a saved photo: sharp on every screen here, and small to load
const ROOMY = 110_000; // characters, about 80 KB
const AT_ONCE = 20; // as many as shop_photos gives

/** A chosen picture, made small enough to save and send, as a data URL. */
export async function shrinkPhoto(file) {
  const picture = await createImageBitmap(file).catch(() => {
    throw new Error('This file can’t be opened as a picture. Choose a JPG, PNG or WebP.');
  });
  const scale = Math.min(1, SIDE / Math.max(picture.width, picture.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(picture.width * scale));
  canvas.height = Math.max(1, Math.round(picture.height * scale));
  const to = canvas.getContext('2d');
  to.fillStyle = '#fff'; // under a picture with a see-through background
  to.fillRect(0, 0, canvas.width, canvas.height);
  to.imageSmoothingQuality = 'high';
  to.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  // Safari can't write WebP and gives a PNG instead, so there it is a JPEG.
  const type = canvas.toDataURL('image/webp').startsWith('data:image/webp') ? 'image/webp' : 'image/jpeg';
  let url;
  for (const quality of [0.82, 0.65, 0.45]) {
    url = canvas.toDataURL(type, quality);
    if (url.length <= ROOMY) break;
  }
  return url;
}

// A photo never changes, since a new one gets a new id. So each is loaded once, and this browser keeps it.
const ready = new Map(); // id: address, or null when it could not be loaded
const loading = new Map();
let waiting = [];

const openKept = () => globalThis.caches ? caches.open('product-photos').catch(() => null) : null;

// All photos asked for at the same moment, such as those of a full Sell screen, are loaded together.
async function loadWaiting() {
  const asked = waiting;
  waiting = [];
  const kept = await openKept();
  const missing = [];
  await Promise.all(asked.map(async ask => {
    const found = await kept?.match(`/photo/${ask.id}`).catch(() => null);
    if (found) ask.done(await found.blob());
    else missing.push(ask);
  }));
  for (let i = 0; i < missing.length; i += AT_ONCE) {
    const some = missing.slice(i, i + AT_ONCE);
    shop.photos(some.map(a => a.id)).then(photos => Promise.all(some.map(async ask => {
      if (!photos[ask.id]) return ask.done(null);
      const blob = await (await fetch(photos[ask.id])).blob();
      kept?.put(`/photo/${ask.id}`, new Response(blob)).catch(() => {});
      ask.done(blob);
    }))).catch(() => some.forEach(ask => ask.done(null)));
  }
}

function load(id) {
  if (!loading.has(id)) {
    loading.set(id, new Promise(done => {
      if (!waiting.length) setTimeout(loadWaiting);
      waiting.push({ id, done });
    }).then(blob => {
      loading.delete(id);
      ready.set(id, blob && URL.createObjectURL(blob));
    }));
  }
  return loading.get(id);
}

/** The address of a photo by its id: undefined while it loads, null when it can't be. That one is tried again the next time it is shown. */
export function usePhoto(id) {
  const [, redraw] = useReducer(n => n + 1, 0);
  useEffect(() => {
    if (!id || ready.get(id)) return undefined;
    let on = true;
    load(id).then(() => on && redraw());
    return () => { on = false; };
  }, [id]);
  return id ? ready.get(id) : null;
}
