import { useEffect, useReducer } from 'react';
import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { shopCall } from './shopApi';

// Photos the shop added to its products (apps/pos/src/photos.js makes and shows them there). A photo never changes, since a new
// one gets a new id. So each is loaded once, and kept where the phone may clear it when it needs the room.
const AT_ONCE = 20; // as many as shop_photos gives
const ready = new Map(); // id: address
const loading = new Map();
let waiting = [];

const isWeb = Platform.OS === 'web';
// iOS wants the ending of a picture. What kind it really is, JPEG or WebP, it reads from the file.
const keptFile = id => new File(Paths.cache, `photo-${id}.jpg`);
const openKept = async () => globalThis.caches ? globalThis.caches.open('product-photos').catch(() => null) : null;

async function findKept(id) {
  try {
    if (!isWeb) {
      const file = keptFile(id);
      return file.exists ? file.uri : null;
    }
    const found = await (await openKept())?.match(`/photo/${id}`);
    return found ? URL.createObjectURL(await found.blob()) : null;
  } catch {
    return null;
  }
}

/** Keeps a photo and gives its address. Without room to keep it, the photo itself is the address. */
async function keep(id, dataUrl) {
  try {
    if (!isWeb) {
      // Under its own name only when it is complete.
      const file = new File(Paths.cache, `photo-${id}.part`);
      await file.write(dataUrl.slice(dataUrl.indexOf(',') + 1), { encoding: 'base64' });
      await file.move(keptFile(id), { overwrite: true });
      return file.uri;
    }
    const blob = await (await fetch(dataUrl)).blob();
    await (await openKept())?.put(`/photo/${id}`, new Response(blob)).catch(() => {});
    return URL.createObjectURL(blob);
  } catch {
    return dataUrl;
  }
}

// All photos asked for at the same moment, such as those of a list, are loaded together.
async function loadWaiting() {
  const asked = waiting;
  waiting = [];
  const missing = [];
  await Promise.all(asked.map(async ask => {
    const found = await findKept(ask.id);
    if (found) ask.done(found);
    else missing.push(ask);
  }));
  for (let i = 0; i < missing.length; i += AT_ONCE) {
    const some = missing.slice(i, i + AT_ONCE);
    shopCall('shop_photos', { p_ids: some.map(a => a.id) })
      .then(photos => Promise.all(some.map(async ask => ask.done(photos[ask.id] ? await keep(ask.id, photos[ask.id]) : null))))
      .catch(() => some.forEach(ask => ask.done(null)));
  }
}

function load(id) {
  if (!loading.has(id)) {
    loading.set(id, new Promise(done => {
      if (!waiting.length) setTimeout(loadWaiting, 0);
      waiting.push({ id, done });
    }).then(address => {
      loading.delete(id);
      ready.set(id, address);
    }));
  }
  return loading.get(id);
}

/** The address of a photo by its id: undefined while it loads, null when it can't be. That one is tried again the next time it is shown. */
export function useProductPhoto(id) {
  const [, redraw] = useReducer(n => n + 1, 0);
  useEffect(() => {
    if (!id || ready.get(id)) return undefined;
    let on = true;
    load(id).then(() => on && redraw());
    return () => {
      on = false;
    };
  }, [id]);
  return id ? ready.get(id) : null;
}
