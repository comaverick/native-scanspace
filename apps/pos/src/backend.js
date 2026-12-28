import { createClient } from '@supabase/supabase-js';
import { createShopApi } from '../../../packages/shared/index.js';

/* global __LOCAL_SHOP__ */
const isLocalShop = __LOCAL_SHOP__;

const TOKEN_KEY = 'pos:local-session';
let onSignedOut = () => {};

// The branch this tab shows, sent with every call: an owner can have another one open on another device.
const BRANCH_KEY = 'pos:branch';
export const shownBranch = () => sessionStorage.getItem(BRANCH_KEY);
export const setShownBranch = id => sessionStorage.setItem(BRANCH_KEY, id);

function localBackend() {
  async function post(path, body = {}, headers = {}) {
    const res = await fetch(`/local${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionStorage.getItem(TOKEN_KEY)}`, ...headers },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (res.status === 401) {
      sessionStorage.removeItem(TOKEN_KEY);
      onSignedOut();
    }
    if (!res.ok) throw new Error(data.message);
    return data;
  }
  return {
    hasSession: async () => Boolean(sessionStorage.getItem(TOKEN_KEY)),
    catalog: async () => {
      const res = await fetch('/rest/v1/rpc/shop_catalog', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!res.ok) throw new Error('The branches could not be loaded.');
      return res.json();
    },
    signUp: async credentials => {
      await post('/sign-up', credentials);
      return 'Sign-in created. Ask the owner to add you to the staff.';
    },
    signIn: async credentials => sessionStorage.setItem(TOKEN_KEY, (await post('/sign-in', credentials)).token),
    signOut: async () => {
      await post('/sign-out').catch(() => {});
      sessionStorage.removeItem(TOKEN_KEY);
    },
    rpc: async (name, args, branch) => (await post('/rpc', { name, args }, branch ? { 'x-branch': branch } : {})).result
  };
}

function supabaseBackend() {
  const client = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY, {
    auth: { storage: sessionStorage }
  });
  client.auth.onAuthStateChange(event => event === 'SIGNED_OUT' && onSignedOut());
  return {
    hasSession: async () => Boolean((await client.auth.getSession()).data.session),
    catalog: async () => {
      const { data, error } = await client.rpc('shop_catalog');
      if (error) throw new Error(error.message);
      return data;
    },
    signIn: async ({ email, password }) => {
      const { error } = await client.auth.signInWithPassword({ email, password });
      if (error) throw new Error(error.message);
    },
    signUp: async ({ email, password }) => {
      const { data, error } = await client.auth.signUp({ email, password });
      if (error) throw new Error(error.message);
      if (data.session) await client.auth.signOut({ scope: 'local' });
      return data.session ? 'Sign-in created. Ask the owner to add you to the staff.'
        : 'Open the link in your email, then ask the owner to add you to the staff.';
    },
    signOut: () => client.auth.signOut({ scope: 'local' }),
    rpc: async (name, args, branch) => {
      const call = client.rpc(name, args);
      const { data, error } = await (branch ? call.setHeader('x-branch', branch) : call);
      if (error) throw new Error(error.message);
      return data;
    }
  };
}

const backend = isLocalShop ? localBackend() : supabaseBackend();

export const { hasSession, signIn, signOut, signUp } = backend;
/** The branches and their phone numbers, from the list the customer app reads too, so no sign-in is needed. */
export const listBranches = async () => (await backend.catalog()).branches;
export const shop = createShopApi((name, args) => backend.rpc(name, args, shownBranch()));
/** The same calls for a branch that is not on the screen yet. */
export const shopAt = branch => createShopApi((name, args) => backend.rpc(name, args, branch));
export function whenSignedOut(callback) {
  onSignedOut = callback;
}
