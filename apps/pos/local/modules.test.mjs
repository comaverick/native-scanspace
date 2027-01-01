import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createShopApi, manilaDay } from '../../../packages/shared/index.js';
import { asUser, callFunction, DEMO_STAFF, openShopDb, signIn, signUp } from './db.mjs';

const HAMMER = 'prod-claw-hammer'; // 685.00, 42 in Makati, 28 in QC
const DRILL = 'prod-drill-18v'; // 6,490.00, 14 in Makati, 9 in QC
let db, owner, manager, cashier, qc, qcManager;
const api = id => createShopApi((name, args) => callFunction(db, id, name, args));
const customer = (name, args) => callFunction(db, null, name, args);
const of = async (who, id) => (await who.products()).find(p => p.id === id);
const item = (productId, quantity, extra) => ({ productId, quantity, ...extra });
const order = (extra = {}) => ({
  p_order_id: randomUUID(), p_branch: 'branch-makati', p_name: 'Ana', p_phone: '0917', p_total: 685 * 2,
  p_pickup_at: new Date(Date.now() + 3600e3).toISOString(), p_items: [item(HAMMER, 2)], ...extra
});

before(async () => {
  db = await openShopDb();
  const as = async email => api(await signIn(db, email, DEMO_STAFF.find(s => s.email === email).password));
  owner = await as('owner@demo.test');
  manager = await as('manager@demo.test');
  cashier = await as('cashier@demo.test');
  qc = await as('qc@demo.test');
  qcManager = await as('qc-manager@demo.test');
});

test('a reservation holds stock until it is collected, and is paid at its own price', async () => {
  const o = order();
  const placed = await customer('shop_place_order', o);
  assert.match(placed.number, /^RES-\d{6}$/);
  assert.equal((await customer('shop_place_order', o)).number, placed.number);
  let p = await of(cashier, HAMMER);
  assert.deepEqual([p.stock, p.available, p.branches['branch-makati']], [42, 40, 40]);
  await assert.rejects(cashier.recordSale({ saleId: randomUUID(), items: [item(HAMMER, 41)], cash: 1e6, total: 685 * 41 }),
    /Only 40 left, with 2 reserved/);

  await assert.rejects(qc.updateOrder(o.p_order_id, 'ready'), /not at your branch/);
  assert.equal((await cashier.updateOrder(o.p_order_id, 'ready')).status, 'ready');
  assert.equal((await customer('shop_orders', { p_ids: [o.p_order_id, randomUUID()] }))[0].status, 'ready');

  await db.query('update products set price = 700 where id = $1', [HAMMER]);
  const pay = { saleId: randomUUID(), orderId: o.p_order_id, cash: 1400, total: 1370 };
  const receipt = await cashier.recordSale(pay);
  assert.deepEqual([receipt.total, receipt.change, receipt.order], [1370, 30, placed.number]);
  assert.equal((await cashier.recordSale(pay)).receiptNo, receipt.receiptNo);
  await db.query('update products set price = 685 where id = $1', [HAMMER]);
  p = await of(cashier, HAMMER);
  assert.deepEqual([p.stock, p.available], [40, 40]);
  await assert.rejects(cashier.recordSale({ ...pay, saleId: randomUUID() }), /no longer waiting/);
  assert.equal((await customer('shop_cancel_order', { p_order_id: o.p_order_id })).status, 'collected');
});

test('a reservation that is cancelled or not picked up in time frees its stock', async () => {
  const [a, b] = [order(), order()];
  await customer('shop_place_order', a);
  await customer('shop_place_order', b);
  const start = (await of(cashier, HAMMER)).available;
  await customer('shop_cancel_order', { p_order_id: a.p_order_id });
  assert.equal((await of(cashier, HAMMER)).available, start + 2);
  await db.query("update orders set expires_at = now() - interval '1 minute' where id = $1", [b.p_order_id]);
  assert.equal((await of(cashier, HAMMER)).available, start + 4);
  assert.equal((await customer('shop_orders', { p_ids: [b.p_order_id] }))[0].status, 'expired');
  await cashier.updateOrder(b.p_order_id, 'cancelled');
});

test('bad reservations are refused', async () => {
  await assert.rejects(customer('shop_place_order', order({ p_items: [item(HAMMER, 500)] })), /Only 20 of .* can be reserved/);
  await assert.rejects(customer('shop_place_order', order({ p_total: 1 })), /price has changed/);
  await assert.rejects(customer('shop_place_order', order({ p_name: ' ' })), /pickup name/);
  await assert.rejects(customer('shop_place_order', order({ p_branch: 'nope' })), /pickup branch/);
  await assert.rejects(customer('shop_place_order', order({ p_pickup_at: '2020-01-01' })), /seven days/);
  await assert.rejects(customer('shop_place_order', order({ p_items: [item(HAMMER, 1), item(HAMMER, 1)] })), /listed twice/);
  const quiet = order({ p_branch: 'branch-bgc', p_items: [item(HAMMER, 1)], p_total: 685 });
  await db.query("update stock set quantity = 100 where branch_id = 'branch-bgc' and product_id = $1", [HAMMER]);
  for (let i = 0; i < 20; i += 1) await customer('shop_place_order', { ...quiet, p_order_id: randomUUID() });
  await assert.rejects(customer('shop_place_order', { ...quiet, p_order_id: randomUUID() }), /too many reservations/);
});

test('orders without staff behind them never empty the counter', async () => {
  const KIT = 'prod-fastener-kit';
  const place = quantity => {
    const o = order({ p_branch: 'branch-qc', p_items: [item(KIT, quantity)], p_total: 540 * quantity });
    return customer('shop_place_order', o).then(() => o.p_order_id);
  };
  const offered = async () => (await customer('shop_catalog')).products.find(p => p.id === KIT).stock['branch-qc'];
  const start = (await of(qc, KIT)).stock;
  await db.query("update stock set quantity = 9 where branch_id = 'branch-qc' and product_id = $1", [KIT]);
  assert.equal(await offered(), 5);
  const first = await place(3);
  await assert.rejects(place(3), /Only 2 of .* can be reserved/);
  const second = await place(2);
  assert.deepEqual([await offered(), (await of(qc, KIT)).available], [0, 4]);
  // Staff know about it now, so it no longer counts against other customers.
  await qc.updateOrder(first, 'ready');
  assert.equal(await offered(), 3);
  await qc.updateOrder(first, 'cancelled');
  await qc.updateOrder(second, 'cancelled');
  await db.query("update stock set quantity = 1 where branch_id = 'branch-qc' and product_id = $1", [KIT]);
  assert.equal(await offered(), 1);
  await db.query("update stock set quantity = $2 where branch_id = 'branch-qc' and product_id = $1", [KIT, start]);
});

test('a product barcode is not a payment reference', async () => {
  await db.query("update products set barcode = '4801234567890' where id = $1", [HAMMER]);
  const pay = { saleId: randomUUID(), items: [item(HAMMER, 1)], total: 685, reference: ' 4801234567890' };
  await assert.rejects(cashier.recordSale({ ...pay, payment: 'gcash' }), /barcode of a product/);
  await assert.rejects(cashier.recordSale({ ...pay, payment: 'card' }), /barcode of a product/);
  await db.query("update products set barcode = '' where id = $1", [HAMMER]);
});

test('refunds give back what was paid, once, and put goods back only when asked', async () => {
  const saleId = randomUUID();
  await cashier.recordSale({ saleId, items: [item(HAMMER, 3)], cash: 2055, total: 2055 });
  const start = (await of(cashier, HAMMER)).stock;
  const refund = (quantity, restock, refundId = randomUUID()) =>
    ({ refundId, saleId, items: [item(HAMMER, quantity)], reason: 'Wrong size', restock });
  await assert.rejects(cashier.refund(refund(1, true)), /Only a manager/);
  await assert.rejects(qcManager.refund(refund(1, true)), /not from your branch/);
  await assert.rejects(qcManager.sale(saleId), /not from your branch/);
  const first = refund(1, true);
  assert.equal((await manager.refund(first)).refunded, 685);
  assert.equal((await manager.refund(first)).refunded, 685);
  assert.equal((await of(cashier, HAMMER)).stock, start + 1);
  const done = await manager.refund(refund(2, false));
  assert.deepEqual([done.refunded, done.items[0].returned], [2055, 3]);
  assert.equal((await of(cashier, HAMMER)).stock, start + 1);
  await assert.rejects(manager.refund(refund(1, true)), /Only 0 of/);
  assert.equal((await cashier.sales({ search: done.receiptNo }))[0].refunded, 2055);
});

test('returning a line bit by bit adds up to the centavo', async () => {
  await db.query("insert into products (id, sku, name, unit, price, allow_fraction) values ('wire', 'W-1', 'Wire', 'metre', 33.33, true)");
  await db.query("insert into stock values ('branch-makati', 'wire', 10)");
  const saleId = randomUUID();
  const total = Math.round(33.33 * 1.001 * 100) / 100;
  await cashier.recordSale({ saleId, items: [item('wire', 1.001)], cash: 100, total });
  for (const q of [0.333, 0.333, 0.335]) {
    await manager.refund({ refundId: randomUUID(), saleId, items: [item('wire', q)], reason: 'x', restock: true });
  }
  assert.equal((await cashier.sale(saleId)).refunded, total);
});

test('a transfer leaves one branch when sent and joins the other when received', async () => {
  const id = randomUUID();
  const [makati, quezon] = [(await of(manager, DRILL)).stock, (await of(qcManager, DRILL)).stock];
  await assert.rejects(qc.requestTransfer({ id, from: 'branch-makati', items: [item(DRILL, 5)] }), /Only a manager/);
  await assert.rejects(qcManager.requestTransfer({ id, from: 'branch-qc', items: [item(DRILL, 5)] }), /branch to ask/);
  const t = await qcManager.requestTransfer({ id, from: 'branch-makati', items: [item(DRILL, 5)] });
  assert.equal(t.status, 'requested');
  await assert.rejects(qcManager.updateTransfer(id, 'sent', [item(DRILL, 5)]), /moved on/);
  await assert.rejects(manager.updateTransfer(id, 'sent', [item(DRILL, 6)]), /Only 5 of/);
  await assert.rejects(manager.updateTransfer(id, 'sent', [item(DRILL, 0)]), /Nothing to send/);
  await manager.updateTransfer(id, 'sent', [item(DRILL, 4)]);
  await manager.updateTransfer(id, 'sent', [item(DRILL, 4)]);
  assert.deepEqual([(await of(manager, DRILL)).stock, (await of(qcManager, DRILL)).stock], [makati - 4, quezon]);
  await assert.rejects(manager.updateTransfer(id, 'cancelled'), /already sent/);
  await assert.rejects(manager.updateTransfer(id, 'received', [item(DRILL, 4)]), /moved on/);
  const end = await qcManager.updateTransfer(id, 'received', [item(DRILL, 3)]);
  assert.deepEqual([end.status, end.items[0].sent, end.items[0].received], ['received', 4, 3]);
  assert.equal((await of(qcManager, DRILL)).stock, quezon + 3);
  assert.equal((await qcManager.movements(DRILL))[0].reference, end.number);
  assert.match((await owner.staff()).activity[0].what, /items missing/);
});

test('a third branch cannot see or touch a transfer', async () => {
  const id = randomUUID();
  await qcManager.requestTransfer({ id, from: 'branch-makati', items: [item(DRILL, 1)] });
  await owner.switchBranch('branch-bgc');
  assert.ok(!(await owner.transfers()).some(t => t.id === id));
  await assert.rejects(owner.updateTransfer(id, 'cancelled'), /not for your branch/);
  await owner.switchBranch('branch-makati');
  assert.equal((await owner.updateTransfer(id, 'cancelled')).status, 'cancelled');
});

test('purchases arrive in parts and close when complete', async () => {
  const supplierId = randomUUID();
  const supplier = { id: supplierId, name: 'Steel Co', contact: '', phone: '', active: true };
  await assert.rejects(manager.saveSupplier(supplier), /Only the owner/);
  await owner.saveSupplier(supplier);
  await assert.rejects(owner.saveSupplier({ ...supplier, id: randomUUID(), name: 'steel co' }), /already a supplier/);
  const id = randomUUID();
  const bought = { id, supplierId, items: [item(HAMMER, 10, { unitCost: 400 })] };
  await assert.rejects(manager.createPurchase(bought), /Only the owner/);
  await assert.rejects(owner.createPurchase({ ...bought, items: [item(HAMMER, 10)] }), /cost of every item/);
  await owner.createPurchase(bought);
  const start = (await of(manager, HAMMER)).stock;
  const requestId = randomUUID();
  await assert.rejects(qcManager.receivePurchase({ requestId, id, items: [item(HAMMER, 1)] }), /not for your branch/);
  await manager.receivePurchase({ requestId, id, items: [item(HAMMER, 6)] });
  await manager.receivePurchase({ requestId, id, items: [item(HAMMER, 6)] });
  assert.equal((await of(manager, HAMMER)).stock, start + 6);
  await assert.rejects(manager.receivePurchase({ requestId: randomUUID(), id, items: [item(HAMMER, 5)] }), /Only 4 of/);
  assert.equal((await manager.receivePurchase({ requestId: randomUUID(), id, items: [item(HAMMER, 4)] })).status, 'closed');
  await assert.rejects(manager.receivePurchase({ requestId: randomUUID(), id, items: [item(HAMMER, 1)] }), /already closed/);
  const second = { ...bought, id: randomUUID() };
  await owner.createPurchase(second);
  assert.equal((await owner.closePurchase(second.id)).status, 'cancelled');
});

test('the owner edits products, and the customer app sees it', async () => {
  const bolt = { id: 'prod-new', sku: 'NEW-1', name: 'Bolt', unit: 'piece', price: 5.5, category: 'Fasteners' };
  await assert.rejects(manager.saveProduct(bolt), /Only the owner/);
  await owner.saveProduct(bolt);
  await assert.rejects(owner.saveProduct({ ...bolt, id: 'other', sku: 'new-1' }), /already uses this SKU/);
  await assert.rejects(owner.saveProduct({ ...bolt, price: 1.234 }), /valid price/);
  const seen = async () => (await customer('shop_catalog')).products.find(p => p.id === 'prod-new');
  assert.equal((await seen()).price, 5.5);
  await owner.saveProduct({ ...bolt, price: 6 });
  assert.match((await owner.staff()).activity[0].what, /from ₱5.50 to ₱6/);
  await owner.saveProduct({ ...bolt, price: 6, active: false });
  assert.equal(await seen(), undefined);
  await assert.rejects(cashier.recordSale({ saleId: randomUUID(), items: [item('prod-new', 1)], cash: 6, total: 6 }), /no longer sold/);
  await owner.saveBranch({ id: 'branch-bgc', name: 'BGC', address: 'Taguig', phone: '1' });
  assert.equal((await owner.me()).branches.find(b => b.id === 'branch-bgc').name, 'BGC');
});

test('the owner gives a product a photo, and everyone sees it', async () => {
  const product = { id: 'prod-photo', sku: 'PH-1', name: 'Level', unit: 'piece', price: 5 };
  const jpeg = (bytes, type = 'jpeg') => `data:image/${type};base64,${Buffer.from(bytes).toString('base64')}`;
  const [first, second] = [jpeg([0xff, 0xd8, 0xff, ...Array(200).fill(1)]), jpeg([...Buffer.from('RIFF0000WEBP'), 7], 'webp')];
  await assert.rejects(manager.saveProduct(product, first), /Only the owner/);
  await assert.rejects(customer('pos_save_product_photo', { p_product: product, p_photo: first }), /permission denied/);
  for (const bad of ['', 'https://example.com/a.jpg', jpeg([1, 2, 3]), jpeg([0xff, 0xd8, 0xff], 'webp'), jpeg([0xff, 0xd8, 0xff], 'svg+xml')]) {
    await assert.rejects(owner.saveProduct(product, bad), /can’t be used/);
  }
  await assert.rejects(owner.saveProduct(product, jpeg([0xff, 0xd8, 0xff, ...Array(300000).fill(1)])), /too large/);
  assert.equal(await of(cashier, product.id), undefined); // a refused photo saves nothing

  const photoOf = async () => {
    const id = (await of(cashier, product.id)).photo;
    assert.equal((await customer('shop_catalog')).products.find(p => p.id === product.id).photo, id);
    assert.equal((await owner.catalog()).find(p => p.id === product.id).photo, id);
    return id;
  };
  await owner.saveProduct(product, first);
  const old = await photoOf();
  assert.deepEqual(await customer('shop_photos', { p_ids: [old, randomUUID()] }), { [old]: first });
  await owner.saveProduct({ ...product, price: 6 });
  assert.equal(await photoOf(), old); // stays when only the price changes
  await owner.saveProduct(product, second);
  const next = await photoOf();
  assert.notEqual(next, old);
  assert.deepEqual(await cashier.photos([old, next]), { [next]: second });
  await owner.saveProduct(product, null);
  assert.equal(await photoOf(), null);
  assert.deepEqual(await cashier.photos([next]), {});
});

test('a new sign-in opens nothing until the owner adds the person', async () => {
  const id = await signUp(db, 'New@Demo.test', 'long-enough');
  await assert.rejects(signUp(db, 'new@demo.test', 'long-enough'), /already has a sign-in/);
  await assert.rejects(signUp(db, 'x@demo.test', 'short'), /at least 8/);
  const person = { email: 'new@demo.test', name: 'New', role: 'cashier', branchId: 'branch-qc', active: true };
  await assert.rejects(api(id).me(), /not set up as shop staff/);
  await assert.rejects(manager.saveStaff(person), /Only the owner/);
  await assert.rejects(owner.saveStaff({ ...person, email: 'nobody@demo.test' }), /No confirmed sign-in/);
  await owner.saveStaff(person);
  assert.equal((await api(id).me()).branch.id, 'branch-qc');
  await owner.saveStaff({ ...person, active: false });
  await assert.rejects(api(id).me(), /not set up as shop staff/);
  await assert.rejects(owner.saveStaff({ email: 'owner@demo.test', name: 'O', role: 'manager', branchId: 'branch-qc', active: true }), /your own owner access/);
  await assert.rejects(manager.switchBranch('branch-qc'), /Only the owner/);
});

test('reports add up, and a manager only sees their own branch', async () => {
  const period = { from: manilaDay(1), to: manilaDay() };
  const all = await owner.report(period);
  assert.equal(all.branches.length, 3);
  assert.equal(all.days.length, 2);
  const net = all.gross - all.refunds;
  assert.ok(Math.abs(all.days.reduce((n, d) => n + d.net, 0) - net) < 0.001);
  assert.ok(Math.abs(all.branches.reduce((n, b) => n + b.net, 0) - net) < 0.001);
  assert.ok(all.low.some(l => l.id === 'prod-impact-driver' && l.branchId === 'branch-qc'));
  assert.deepEqual((await qcManager.report({ ...period, branch: null })).branches.map(b => b.id), ['branch-qc']);
  assert.deepEqual((await qcManager.report({ ...period, branch: 'branch-makati' })).branches.map(b => b.id), ['branch-qc']);
  await assert.rejects(cashier.report(period), /Only a manager/);
});

test('every stock count is the sum of its recorded changes', async () => {
  const { rows } = await db.query(`select s.branch_id, s.product_id from stock s
    join lateral (select balance from stock_movements m where m.branch_id = s.branch_id and m.product_id = s.product_id
      order by id desc limit 1) m on true
    where m.balance <> s.quantity and s.branch_id <> 'branch-bgc'`);
  assert.deepEqual(rows, []);
});

test('customers without a sign-in can call the shop functions and nothing else', async () => {
  const { rows } = await db.query(`select p.oid::regprocedure::text as f, p.proname from pg_proc p
    where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and has_function_privilege('anon', p.oid, 'execute')`);
  assert.deepEqual(rows.map(r => r.proname).sort(), ['shop_cancel_order', 'shop_catalog', 'shop_orders', 'shop_photos', 'shop_place_order']);
  await assert.rejects(asUser(db, null, 'select * from private.held'), /permission denied/);
  await assert.rejects(customer('pos_products', {}), /permission denied/);
});

test('a demo shop from the first version is brought up to date with its sales', async t => {
  const dir = fs.mkdtempSync(new URL('../.local-db-test-', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const old = await PGlite.create(dir);
  await old.exec(`create role anon nologin; create role authenticated nologin; create schema auth;
    create table auth.users (id uuid primary key, email text unique not null, password text not null);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, public to anon, authenticated;`);
  await old.exec(fs.readFileSync(new URL('../../../supabase/migrations/20261222090000_shop.sql', import.meta.url), 'utf8'));
  await old.exec("insert into branches values ('branch-makati', 'MKT-01', 'M'), ('branch-qc', 'QC-02', 'Q'); insert into products (id, sku, name, unit, price) values ('kept', 'K', 'Kept', 'piece', 1)");
  await old.close();
  for (let i = 0; i < 2; i += 1) {
    const upgraded = await openShopDb(dir);
    const id = await signIn(upgraded, 'owner@demo.test', 'demo-owner');
    assert.equal((await callFunction(upgraded, id, 'pos_products'))[0].id, 'kept');
    await upgraded.close();
  }
});

test('GCash and card sales keep their reference, and one GCash payment pays for one sale', async () => {
  const pay = extra => ({ saleId: randomUUID(), items: [item('prod-fastener-kit', 1)], total: 540, ...extra });
  const first = pay({ payment: 'gcash', reference: '9012 345 678901' });
  const paid = await cashier.recordSale(first);
  assert.deepEqual([paid.payment, paid.reference, paid.cash, paid.change], ['gcash', '9012345678901', 0, 0]);
  assert.equal((await cashier.recordSale(first)).receiptNo, paid.receiptNo);
  await assert.rejects(qc.recordSale(pay({ payment: 'gcash', reference: '9012345678901' })), /already used/);
  await assert.rejects(cashier.recordSale(pay({ payment: 'gcash', reference: ' ' })), /reference number/);
  await assert.rejects(cashier.recordSale(pay({ payment: 'iou', reference: '12345' })), /how the customer pays/);
  await assert.rejects(cashier.recordSale(pay({ cash: null })), /cash received/);
  // card slips repeat their short numbers
  await cashier.recordSale(pay({ payment: 'card', reference: '123456' }));
  await qc.recordSale(pay({ payment: 'card', reference: '123456' }));

  const back = { saleId: paid.id, items: [item('prod-fastener-kit', 1)], reason: 'Broken', restock: false };
  await assert.rejects(manager.refund({ refundId: randomUUID(), ...back, method: 'card' }), /how the money goes back/);
  assert.equal((await manager.refund({ refundId: randomUUID(), ...back, method: 'gcash' })).refunded, 540);
  const { payments, gross, refunds } = await owner.report({ from: manilaDay(1), to: manilaDay() });
  assert.deepEqual(payments.map(p => p.method), ['cash', 'gcash', 'card']);
  assert.deepEqual(payments.slice(1).map(p => p.net), [0, 1080]);
  assert.ok(Math.abs(payments.reduce((n, p) => n + p.net, 0) - (gross - refunds)) < 0.001);
});

test('a drawer count takes in each cash sale and refund once', async () => {
  const kit = extra => ({ saleId: randomUUID(), items: [item('prod-fastener-kit', 1)], cash: 1000, total: 540, ...extra });
  const before = await qc.cash();
  await qc.countCash({ id: randomUUID(), counted: before.expected, leftIn: before.expected });
  const start = await qc.cash();
  assert.deepEqual([start.sales, start.refunds, start.expected, start.counts[0].difference], [0, 0, before.expected, 0]);

  const sold = await qc.recordSale(kit());
  await qc.recordSale(kit());
  await qc.recordSale(kit({ payment: 'card', reference: '7777' }));
  await qcManager.refund({ refundId: randomUUID(), saleId: sold.id, items: [item('prod-fastener-kit', 1)], reason: 'Extra', restock: true });
  assert.equal((await qc.cash()).expected, before.expected + 540);

  const id = randomUUID();
  const counted = before.expected + 500;
  const after = await qc.countCash({ id, counted, leftIn: 100, note: 'Short' });
  assert.equal(after.counts[0].difference, -40);
  assert.deepEqual([after.opening, after.sales, after.refunds, after.expected], [100, 0, 0, 100]);
  assert.equal((await qc.countCash({ id, counted, leftIn: 100 })).counts.length, after.counts.length);
  await assert.rejects(qc.countCash({ id: randomUUID(), counted: 50, leftIn: 60 }), /more than what you counted/);
  assert.equal((await cashier.cash()).counts.length, 0);
  assert.match((await owner.staff()).activity[0].what, /₱40\.00 short/);
});

test('a barcode belongs to one product', async () => {
  const [a, b] = await owner.catalog();
  await owner.saveProduct({ ...a, barcode: '4800 0165 5113' });
  assert.equal((await of(cashier, a.id)).barcode, '480001655113');
  await assert.rejects(owner.saveProduct({ ...b, barcode: '480001655113' }), /already uses this barcode/);
  await owner.saveProduct({ ...b, barcode: '' });
});
