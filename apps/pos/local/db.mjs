// The shop database on this computer, for demos and tests: real Postgres (PGlite) running the same migration files as
// Supabase, plus a stand-in for the parts Supabase provides (sign-in and its roles). Never used by a published POS.
import { Buffer } from 'node:buffer';
import fs from 'node:fs';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const root = new URL('../../../', import.meta.url);

// Demo accounts, for the local database only.
export const DEMO_STAFF = [
  { email: 'cashier@demo.test', password: 'demo-cashier', name: 'Demo Cashier', role: 'cashier', branch: 'branch-makati' },
  { email: 'owner@demo.test', password: 'demo-owner', name: 'Demo Owner', role: 'owner', branch: 'branch-makati' },
  { email: 'manager@demo.test', password: 'demo-manager', name: 'Demo Manager', role: 'manager', branch: 'branch-makati' },
  { email: 'qc@demo.test', password: 'demo-qc', name: 'Demo QC Cashier', role: 'cashier', branch: 'branch-qc' },
  { email: 'qc-manager@demo.test', password: 'demo-qc-manager', name: 'Demo QC Manager', role: 'manager', branch: 'branch-qc' }
];

const SUPABASE_STAND_IN = `
  create role anon nologin; create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key, email text unique not null, password text not null);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  grant usage on schema auth, public to anon, authenticated;
  alter default privileges in schema public grant all on tables to anon, authenticated;
  alter default privileges in schema public grant all on functions to anon, authenticated;
`;

/** The customer app's own product list, so there is one source for the sample data. */
export function sampleCatalog() {
  const source = fs.readFileSync(new URL('apps/ecommerce/src/data/catalog.js', root), 'utf8')
    .replace(/^const (\w+) = require\([^)]*\);\r?$/gm, 'const $1 = null;')
    .replace(/^export (const|function)/gm, '$1');
  return new Function(`${source}\nreturn { branches: STORE_BRANCHES, products: STORE_PRODUCTS };`)();
}

const hash = (password, salt) => scryptSync(password, salt, 32);

async function addSignIn(tx, email, password) {
  const id = randomUUID();
  const salt = randomBytes(16);
  await tx.query('insert into auth.users (id, email, password) values ($1, $2, $3)',
    [id, email, `${salt.toString('hex')}:${hash(password, salt).toString('hex')}`]);
  return id;
}

async function fillWithSamples(tx) {
  const { branches, products } = sampleCatalog();
  for (const b of branches) {
    await tx.query('insert into branches values ($1, $2, $3, $4, $5)', [b._id, b.code, b.name, b.address, b.phone]);
  }
  for (const p of products) {
    await tx.query('insert into products (id, sku, name, brand, category, unit, price) values ($1, $2, $3, $4, $5, $6, $7)',
      [p._id, p.sku, p.name, p.brand, p.category, p.unit, p.sellingPrice]);
    for (const [branch, quantity] of Object.entries(p.branchStock)) {
      await tx.query('insert into stock values ($1, $2, $3)', [branch, p._id, quantity]);
    }
  }
}

/** Opens the shop database, up to date. */
export async function openShopDb(dataDir) {
  return bringUpToDate(await PGlite.create(dataDir));
}

/** Adds what a database made by an older version lacks, without losing its sales. */
export async function bringUpToDate(db) {
  await db.transaction(async tx => {
    const has = async name => (await tx.query('select to_regclass($1) is not null as yes', [name])).rows[0].yes;
    const isNew = !(await has('public.products'));
    if (isNew) await tx.exec(SUPABASE_STAND_IN);
    await tx.exec(`alter table auth.users add column if not exists email_confirmed_at timestamptz default now();
      create schema if not exists local; create table if not exists local.migrations (file text primary key)`);

    const dir = new URL('supabase/migrations/', root);
    const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
    // Databases from before this list was kept already have the first file.
    if (!isNew) await tx.query('insert into local.migrations values ($1) on conflict do nothing', [files[0]]);
    const done = new Set((await tx.query('select file from local.migrations')).rows.map(r => r.file));
    for (const file of files.filter(f => !done.has(f))) {
      await tx.exec(fs.readFileSync(new URL(file, dir), 'utf8'));
      await tx.query('insert into local.migrations values ($1)', [file]);
    }

    if (isNew) await fillWithSamples(tx);
    for (const p of sampleCatalog().products) {
      await tx.query("update products set description = $2 where id = $1 and description = ''", [p._id, p.description]);
    }
    for (const s of DEMO_STAFF) {
      if ((await tx.query('select 1 from auth.users where email = $1', [s.email])).rows.length) continue;
      await tx.query('insert into staff (user_id, name, branch_id, role) values ($1, $2, $3, $4)',
        [await addSignIn(tx, s.email, s.password), s.name, s.branch, s.role]);
    }
  });
  return db;
}

/** A new sign-in. It opens nothing until the owner adds the person to the staff. */
export async function signUp(db, email, password) {
  const address = String(email).trim().toLowerCase();
  if (!/^\S+@\S+\.\S+$/.test(address)) throw new Error('Enter a valid email.');
  if (String(password).length < 8) throw new Error('Use a password of at least 8 characters.');
  if ((await db.query('select 1 from auth.users where email = $1', [address])).rows.length) {
    throw new Error('This email already has a sign-in.');
  }
  return addSignIn(db, address, String(password));
}

export async function signIn(db, email, password) {
  const { rows } = await db.query('select id, password from auth.users where email = $1', [String(email).trim().toLowerCase()]);
  if (!rows.length) return null;
  const [salt, stored] = rows[0].password.split(':').map(part => Buffer.from(part, 'hex'));
  return timingSafeEqual(hash(String(password), salt), stored) ? rows[0].id : null;
}

/** Runs a query as a signed-in person (or as a visitor with no user id), with only the rights Supabase would give them. */
export function asUser(db, userId, sql, params, headers = {}) {
  return db.transaction(async tx => {
    await tx.query("select set_config('request.headers', $1, true)", [JSON.stringify(headers)]);
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [userId || '']);
    await tx.exec(`set local role ${userId ? 'authenticated' : 'anon'}`);
    return (await tx.query(sql, params)).rows;
  });
}

/** Calls a database function by name with named arguments, as Supabase's rpc does. `branch` is the one on the caller's screen. */
export async function callFunction(db, userId, name, args = {}, branch = null) {
  const names = Object.keys(args);
  if (![name, ...names].every(n => /^[a-z_]+$/.test(n))) throw new Error('Unknown request.');
  const list = names.map((n, i) => `${n} => $${i + 1}`).join(', ');
  const rows = await asUser(db, userId, `select to_jsonb(public.${name}(${list})) as result`, Object.values(args),
    branch ? { 'x-branch': branch } : {});
  return rows[0].result;
}
