// The shop's database, shared with the staff system in apps/pos. Off until EXPO_PUBLIC_SHOP_URL is set: the app then
// keeps its built-in product list and saves reservations on the phone only.
const SHOP_URL = process.env.EXPO_PUBLIC_SHOP_URL || '';
const SHOP_KEY = process.env.EXPO_PUBLIC_SHOP_KEY || '';
const TIMEOUT_MS = 15000;

export const isShopOnline = Boolean(SHOP_URL);

/** Calls one of the shop_* functions. Throws an Error with a message to show. */
export async function shopCall(name, args = {}) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  let response;
  let body;
  try {
    response = await fetch(`${SHOP_URL}/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: SHOP_KEY },
      body: JSON.stringify(args),
      signal: abort.signal
    });
    body = await response.json();
  } catch {
    throw new Error('Can’t reach the shop. Check your connection and try again.');
  } finally {
    clearTimeout(timer);
  }
  if (!response.ok) throw new Error(body?.message || 'Something went wrong. Please try again.');
  return body;
}
