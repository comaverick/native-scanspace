// Writes live-setup.sql: everything the live Supabase project needs, to paste into its SQL editor.
// Safe to run again later: each step runs once, and what the shop has recorded stays.
//   npm run live-setup
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { sampleCatalog } from './local/db.mjs';

const text = value => `'${String(value ?? '').replaceAll("'", "''")}'`;

export function liveSetupSql() {
  const dir = new URL('../../supabase/migrations/', import.meta.url);
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  const steps = files.map(file => `
do $step$ begin
  if not exists (select 1 from private.shop_setup where step = ${text(file)}) then
    execute $file$
${fs.readFileSync(new URL(file, dir), 'utf8').replaceAll('\r\n', '\n')}
    $file$;
    insert into private.shop_setup values (${text(file)});
  end if;
end $step$;
`).join('');

  const { branches, products } = sampleCatalog();
  const samples = [
    ...branches.map(b => `insert into public.branches (id, code, name, address, phone) values (${[b._id, b.code, b.name, b.address, b.phone].map(text).join(', ')});`),
    ...products.map(p => `insert into public.products (id, sku, name, brand, category, description, unit, price) values (${[p._id, p.sku, p.name, p.brand, p.category, p.description, p.unit].map(text).join(', ')}, ${Number(p.sellingPrice)});`),
    ...products.flatMap(p => Object.entries(p.branchStock).map(([branch, quantity]) =>
      `insert into public.stock (branch_id, product_id, quantity) values (${text(branch)}, ${text(p._id)}, ${Number(quantity)});`))
  ];

  return `-- Multirays shop: setup for the live Supabase project. Made by "npm run live-setup" in apps/pos.
-- 1. In Supabase, open Authentication > Users and add yourself with your email and a password.
-- 2. Put that email and your name between the quotes on the two lines marked HERE.
-- 3. Paste this whole file into the SQL editor and run it. It adds the shop's tables and leaves room scans alone.
-- If anything fails, nothing is changed.

begin;

create temporary table shop_owner on commit drop as select
  'you@example.com'::text as email, -- HERE
  'Your Name'::text as name;        -- HERE

do $check$ begin
  if not exists (select 1 from auth.users u, shop_owner o where lower(u.email) = lower(trim(o.email))) then
    raise exception 'No sign-in uses the email on the line marked HERE. Add it under Authentication > Users first.';
  end if;
end $check$;

create schema if not exists private;
revoke all on schema private from public;
create table if not exists private.shop_setup (step text primary key);
revoke all on private.shop_setup from public, anon, authenticated;

-- A project that ran the first, smaller setup file already has the first step.
do $first$ begin
  if to_regclass('public.stock_movements') is not null and not exists (select 1 from private.shop_setup) then
    insert into private.shop_setup values (${text(files[0])});
  end if;
end $first$;
${steps}
-- Sample branches, products and counts, only while the shop is empty.
do $samples$ begin
  if not exists (select 1 from public.branches) and not exists (select 1 from public.products) then
${samples.map(line => `    ${line}`).join('\n')}
  end if;
end $samples$;

insert into public.staff (user_id, name, branch_id, role)
select u.id, trim(o.name), (select id from public.branches order by code limit 1), 'owner'
from auth.users u, shop_owner o where lower(u.email) = lower(trim(o.email))
on conflict (user_id) do update set role = 'owner', active = true;

notify pgrst, 'reload schema';
commit;

select (select count(*) from public.branches) as branches, (select count(*) from public.products) as products,
  (select string_agg(name, ', ') from public.staff where role = 'owner') as owners;
`.replaceAll(/\n{3,}/g, '\n\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = new URL('live-setup.sql', import.meta.url);
  fs.writeFileSync(out, liveSetupSql());
  console.log(`Wrote ${fileURLToPath(out)}`);
}
