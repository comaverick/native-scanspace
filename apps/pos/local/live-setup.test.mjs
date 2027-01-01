import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { liveSetupSql } from '../live-setup.mjs';
import { callFunction } from './db.mjs';

const OWNER = '00000000-0000-4000-8000-000000000001';
const sql = liveSetupSql().replace('you@example.com', 'Me@Shop.test').replace('Your Name', "Ana O''Neil");
// As Supabase starts out: its roles and sign-ins, everything in public open by default, and room scans already there.
const project = async () => {
  const db = await PGlite.create();
  await db.exec(`create role anon nologin; create role authenticated nologin; create schema auth;
    create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on functions to anon, authenticated;
    create table public.scan_captures (id text primary key); insert into public.scan_captures values ('room');
    insert into auth.users values ('${OWNER}', 'me@shop.test', now())`);
  return db;
};
const check = async db => {
  const me = await callFunction(db, OWNER, 'pos_me');
  assert.deepEqual([me.name, me.role, me.branches.length], ["Ana O'Neil", 'owner', 3]);
  assert.equal((await callFunction(db, OWNER, 'pos_products')).length, 29);
  assert.equal((await callFunction(db, null, 'shop_catalog')).products.length, 29);
  assert.deepEqual(await callFunction(db, null, 'shop_photos', { p_ids: [OWNER] }), {});
  await assert.rejects(callFunction(db, null, 'pos_products'), /permission denied/);
  assert.equal((await db.query('select * from public.scan_captures')).rows.length, 1);
};

test('the setup file sets up an empty project, and running it again changes nothing', async () => {
  const db = await project();
  await db.exec(sql);
  await check(db);
  await callFunction(db, OWNER, 'pos_adjust_stock', { p_request_id: OWNER, p_product_id: 'prod-claw-hammer', p_reason: 'recount', p_quantity: 7 });
  await db.exec(sql);
  await check(db);
  assert.equal((await callFunction(db, OWNER, 'pos_products')).find(p => p.id === 'prod-claw-hammer').stock, 7);
});

test('it also brings a project with only the first version up to date', async () => {
  const db = await project();
  await db.exec(fs.readFileSync(new URL('../../../supabase/migrations/20261222090000_shop.sql', import.meta.url), 'utf8'));
  await db.exec(sql);
  await check(db);
});

test('with the email not filled in, it stops and changes nothing', async () => {
  const db = await project();
  await assert.rejects(db.exec(liveSetupSql()), /marked HERE/);
  await db.exec('rollback');
  assert.equal((await db.query("select to_regclass('public.products') as t")).rows[0].t, null);
});
