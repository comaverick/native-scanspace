import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { before, test } from 'node:test';
import { createShopApi, lineCentavos } from '../../../packages/shared/index.js';
import { asUser, callFunction, DEMO_STAFF, openShopDb, signIn } from './db.mjs';

const HAMMER = 'prod-claw-hammer'; // 685.00, 42 in Makati, 28 in QC
let db, cashier, manager, qc, cashierId;
const api = id => createShopApi((name, args) => callFunction(db, id, name, args));
const stockOf = async (who, id) => (await who.products()).find(p => p.id === id).stock;
const sale = (quantity, extra = {}) => ({
  saleId: randomUUID(), items: [{ productId: HAMMER, quantity }], cash: 685 * quantity, total: 685 * quantity, ...extra
});

before(async () => {
  db = await openShopDb();
  const idOf = email => signIn(db, email, DEMO_STAFF.find(s => s.email === email).password);
  cashierId = await idOf('cashier@demo.test');
  cashier = api(cashierId);
  manager = api(await idOf('manager@demo.test'));
  qc = api(await idOf('qc@demo.test'));
});

test('sign-in accepts the right password only', async () => {
  assert.ok(cashierId);
  assert.equal(await signIn(db, 'cashier@demo.test', 'wrong'), null);
  assert.equal(await signIn(db, 'nobody@demo.test', 'demo-cashier'), null);
});

test('sample data is the app catalog', async () => {
  assert.equal((await cashier.products()).length, 29);
  assert.equal((await cashier.me()).branch.id, 'branch-makati');
});

test('a sale lowers that branch only, and gives change', async () => {
  const receipt = await cashier.recordSale(sale(2, { cash: 1500 }));
  assert.equal(receipt.total, 1370);
  assert.equal(receipt.change, 130);
  assert.match(receipt.receiptNo, /^MKT-01-\d{6}$/);
  assert.equal(await stockOf(cashier, HAMMER), 40);
  assert.equal(await stockOf(qc, HAMMER), 28);
});

test('the same sale sent twice counts once', async () => {
  const s = sale(1);
  const start = await stockOf(cashier, HAMMER);
  const [a, b] = [await cashier.recordSale(s), await cashier.recordSale(s)];
  assert.equal(a.receiptNo, b.receiptNo);
  assert.equal(await stockOf(cashier, HAMMER), start - 1);
  await assert.rejects(qc.recordSale(s), /someone else/);
  // Changed after the first try was saved: the old receipt would hide the unpaid items.
  for (const changed of [sale(2), sale(1, { cash: 1000 }), sale(1, { payment: 'gcash', reference: '777712345678' }),
    sale(1, { items: [{ productId: 'prod-fastener-kit', quantity: 1 }] })]) {
    await assert.rejects(cashier.recordSale({ ...changed, saleId: s.saleId }), new RegExp(`Already saved .* receipt ${a.receiptNo}`));
  }
  assert.equal(await stockOf(cashier, HAMMER), start - 1);
});

test('each screen works in the branch it shows', async () => {
  const at = async (email, branch) => {
    const id = await signIn(db, email, DEMO_STAFF.find(s => s.email === email).password);
    return createShopApi((name, args) => callFunction(db, id, name, args, branch));
  };
  const till = await at('owner@demo.test', 'branch-makati');
  const phone = await at('owner@demo.test', 'branch-qc');
  const [makati, quezon] = [await stockOf(cashier, HAMMER), await stockOf(qc, HAMMER)];
  await phone.switchBranch('branch-qc');
  assert.equal((await till.me()).branch.id, 'branch-makati');
  await till.recordSale(sale(1));
  assert.deepEqual([await stockOf(cashier, HAMMER), await stockOf(qc, HAMMER)], [makati - 1, quezon]);
  await phone.switchBranch('branch-makati');

  // Others can't choose: a page still showing their old branch is stopped, and told the new one.
  const moved = await at('qc@demo.test', 'branch-makati');
  await assert.rejects(moved.recordSale(sale(1)), /moved to another branch/);
  await assert.rejects(moved.products(), /moved to another branch/);
  assert.equal((await moved.me()).branch.id, 'branch-qc');
});

test('bad sales are refused and change nothing', async () => {
  const start = await stockOf(cashier, HAMMER);
  await assert.rejects(cashier.recordSale(sale(1000)), /Not enough stock/);
  await assert.rejects(cashier.recordSale(sale(1, { cash: 600 })), /less than the total/);
  await assert.rejects(cashier.recordSale(sale(1, { total: 1, cash: 1 })), /price has changed/);
  await assert.rejects(cashier.recordSale(sale(-1, { cash: 0 })), /valid quantity/);
  await assert.rejects(cashier.recordSale(sale(0.5)), /valid quantity/);
  await assert.rejects(cashier.recordSale(sale(1, { items: [] })), /at least one item/);
  await assert.rejects(cashier.recordSale(sale(1, { items: [{ productId: 'nope', quantity: 1 }] })), /no longer sold/);
  // the first item has stock, the second does not: neither may move
  await assert.rejects(cashier.recordSale({
    saleId: randomUUID(), cash: 99999999, total: 685 + 5000 * 540,
    items: [{ productId: HAMMER, quantity: 1 }, { productId: 'prod-fastener-kit', quantity: 5000 }]
  }), /Not enough stock/);
  assert.equal(await stockOf(cashier, HAMMER), start);
});

test('receipt numbers have no gaps, and each branch counts its own', async () => {
  const number = async who => Number((await who.recordSale(sale(1))).receiptNo.split('-').at(-1));
  const first = await number(cashier);
  await assert.rejects(cashier.recordSale(sale(1000)));
  assert.equal(await number(cashier), first + 1);
  assert.equal(await number(qc), 1);
});

test('managers adjust stock, cashiers cannot', async () => {
  const start = await stockOf(manager, HAMMER);
  const adjust = (who, reason, quantity, requestId = randomUUID()) =>
    who.adjustStock({ requestId, productId: HAMMER, reason, quantity, note: '' });
  await assert.rejects(adjust(cashier, 'delivery', 5), /Only a manager/);
  const id = randomUUID();
  assert.equal(await adjust(manager, 'delivery', 10, id), start + 10);
  assert.equal(await adjust(manager, 'delivery', 10, id), start + 10);
  assert.equal(await adjust(manager, 'damage', 3), start + 7);
  assert.equal(await adjust(manager, 'recount', 12), 12);
  await assert.rejects(adjust(manager, 'damage', 13), /Only 12 in stock/);
  await assert.rejects(adjust(manager, 'sale', 1), /Choose a reason/);
  assert.equal(await stockOf(qc, HAMMER), 27);
});

test('recorded movements add up to the stock', async () => {
  const { rows } = await db.query(`select 42 + sum(change) as total from stock_movements
    where branch_id = 'branch-makati' and product_id = $1`, [HAMMER]);
  assert.equal(Number(rows[0].total), await stockOf(cashier, HAMMER));
});

test('no one reads or writes the tables directly', async () => {
  for (const user of [cashierId, null]) {
    for (const table of ['branches', 'products', 'stock', 'staff', 'sales', 'sale_items', 'stock_movements',
      'orders', 'order_items', 'refunds', 'refund_items', 'transfers', 'transfer_items', 'suppliers', 'purchases',
      'purchase_items', 'activity', 'cash_counts', 'product_photos']) {
      await assert.rejects(asUser(db, user, `select * from public.${table}`), /permission denied/);
      await assert.rejects(asUser(db, user, `delete from public.${table}`), /permission denied/);
      await assert.rejects(asUser(db, user, `truncate public.${table} cascade`), /permission denied/);
    }
    await assert.rejects(asUser(db, user, 'select private.current_staff()'), /permission denied/);
  }
  await assert.rejects(callFunction(db, null, 'pos_products'), /permission denied/);
  await assert.rejects(api(randomUUID()).products(), /not set up as shop staff/);
});

test('staff who left are locked out', async () => {
  await db.query('update staff set active = false where user_id = $1', [cashierId]);
  await assert.rejects(cashier.products(), /not set up as shop staff/);
  await db.query('update staff set active = true where user_id = $1', [cashierId]);
});

test('items sold by weight allow decimals, and prices round as the screen does', async () => {
  await db.query("insert into products (id, sku, name, unit, price, allow_fraction) values ('nails', 'N-1', 'Nails', 'kilo', 99.95, true)");
  await db.query("insert into stock values ('branch-makati', 'nails', 100)");
  for (const quantity of [0.5, 0.125, 1.333, 2.7]) {
    const total = lineCentavos(99.95, quantity) / 100;
    const receipt = await cashier.recordSale({ saleId: randomUUID(), items: [{ productId: 'nails', quantity }], cash: 1000, total });
    assert.equal(receipt.total, total);
  }
  assert.equal(await stockOf(cashier, 'nails'), 95.342);
});
