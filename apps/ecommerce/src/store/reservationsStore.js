import { create } from 'zustand';
import { applyShopCatalog, getBranchById, getBranchStock, STORE_PRODUCTS } from '@/data/catalog';
import { randomUuid } from '@/lib/crypto';
import { philippineFields, pickupError } from '@/lib/pickupSchedule';
import { isShopOnline, shopCall } from '@/lib/shopApi';
import { storageGet, storageSet } from '@/lib/storage';

const STORAGE_KEY = 'customer:local-reservations-v1';

export function isReservationHeld(reservation) {
  return ['ACTIVE', 'READY_FOR_PICKUP'].includes(reservation.status) && new Date(reservation.expiresAt).getTime() > Date.now();
}

export function computeReservedStockMap(records) {
  const map = {};
  // The shop's own counts already leave out what is reserved.
  if (isShopOnline) return map;
  for (const record of records) {
    if (!isReservationHeld(record)) continue;
    for (const item of record.items) {
      const key = `${record.branch._id}:${item.productId}`;
      map[key] = (map[key] || 0) + item.quantity;
    }
  }
  return map;
}

function persist(records) {
  void storageSet(STORAGE_KEY, JSON.stringify(records));
}

function generateReservationNumber() {
  const year = new Date().getFullYear();
  const suffix = Math.floor(100000 + Math.random() * 900000);
  return `RES-${year}-${suffix}`;
}

const ORDER_STATUS = {
  placed: 'ACTIVE',
  ready: 'READY_FOR_PICKUP',
  collected: 'COMPLETED',
  cancelled: 'CANCELLED',
  expired: 'EXPIRED'
};

function fromShopOrder(order) {
  return {
    id: order.id,
    online: true,
    reservationNumber: order.number,
    status: ORDER_STATUS[order.status],
    branch: getBranchById(order.branchId),
    customerName: order.customerName,
    customerPhone: order.customerPhone || undefined,
    pickupAt: order.pickupAt,
    expiresAt: order.expiresAt,
    items: order.items,
    total: order.total,
    createdAt: order.createdAt
  };
}

// The last reservation that was sent, so trying the same one again after a lost connection doesn't make a second.
let lastSent = null;

export const useReservationsStore = create((set, get) => ({
  records: [],
  hydrated: false,
  hydrate: async () => {
    try {
      const raw = await storageGet(STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      set({
        records: Array.isArray(parsed) ? parsed : [],
        hydrated: true
      });
    } catch {
      set({
        records: [],
        hydrated: true
      });
    }
  },
  // Fresh products, stock and reservation statuses from the shop. A new records list makes every screen count again.
  sync: async () => {
    if (!isShopOnline) return;
    try {
      const ids = get().records.filter(r => r.online).map(r => r.id).slice(0, 100);
      const [catalog, orders] = await Promise.all([shopCall('shop_catalog'), ids.length ? shopCall('shop_orders', {
        p_ids: ids
      }) : []]);
      applyShopCatalog(catalog);
      const fresh = new Map(orders.map(o => [o.id, fromShopOrder(o)]));
      const next = get().records.map(r => fresh.get(r.id) || r);
      persist(next);
      set({
        records: next
      });
    } catch {
      // No connection: the last known list stays until the next try.
    }
  },
  createReservation: async input => {
    const branch = getBranchById(input.branchId);
    if (!branch) {
      throw new Error('Choose a valid pickup branch.');
    }
    if (!input.customerName.trim()) {
      throw new Error('Enter a pickup name.');
    }
    const pickupMs = new Date(input.pickupAt).getTime();
    const pickup = Number.isFinite(pickupMs) ? philippineFields(pickupMs) : {};
    const timeProblem = pickupError(pickup.date, pickup.time);
    if (timeProblem) {
      throw new Error(timeProblem);
    }
    const reservedMap = computeReservedStockMap(get().records);
    const items = [];
    for (const line of input.items) {
      const product = STORE_PRODUCTS.find(p => p._id === line.productId);
      if (!product) {
        throw new Error('One of the items in your cart is no longer available.');
      }
      const available = getBranchStock(product, branch._id, reservedMap);
      if (line.quantity > available) {
        throw new Error(`Only ${available} of ${product.name} available at ${branch.name}.`);
      }
      items.push({
        productId: product._id,
        name: product.name,
        quantity: line.quantity,
        unitPrice: product.sellingPrice,
        unit: product.unit,
        total: Number((product.sellingPrice * line.quantity).toFixed(2))
      });
    }
    if (!items.length) {
      throw new Error('Add at least one item to reserve.');
    }
    if (isShopOnline) {
      const args = {
        p_branch: branch._id,
        p_name: input.customerName.trim(),
        p_phone: input.customerPhone.trim(),
        p_pickup_at: new Date(pickupMs).toISOString(),
        p_items: input.items,
        p_total: Number(items.reduce((sum, item) => sum + item.total, 0).toFixed(2))
      };
      const same = JSON.stringify(args);
      if (lastSent?.same !== same) lastSent = {
        same,
        id: randomUuid()
      };
      try {
        const order = fromShopOrder(await shopCall('shop_place_order', {
          p_order_id: lastSent.id,
          ...args
        }));
        lastSent = null;
        const saved = [order, ...get().records.filter(r => r.id !== order.id)];
        persist(saved);
        set({
          records: saved
        });
        return order;
      } finally {
        // Also when it was refused: a price or count has likely changed.
        void get().sync();
      }
    }
    const record = {
      id: randomUuid(),
      reservationNumber: generateReservationNumber(),
      status: 'ACTIVE',
      branch,
      customerName: input.customerName.trim().slice(0, 100),
      customerPhone: input.customerPhone.trim().slice(0, 30) || undefined,
      pickupAt: new Date(pickupMs).toISOString(),
      expiresAt: new Date(pickupMs + 2 * 60 * 60 * 1000).toISOString(),
      items,
      total: Number(items.reduce((sum, item) => sum + item.total, 0).toFixed(2)),
      createdAt: new Date().toISOString()
    };
    const next = [record, ...get().records];
    persist(next);
    set({
      records: next
    });
    return record;
  },
  cancelReservation: async id => {
    if (get().records.find(r => r.id === id)?.online) {
      const order = await shopCall('shop_cancel_order', {
        p_order_id: id
      });
      if (!order) throw new Error('This reservation could not be found.');
      const saved = get().records.map(r => r.id === id ? fromShopOrder(order) : r);
      persist(saved);
      set({
        records: saved
      });
      void get().sync();
      return get().records.find(r => r.id === id);
    }
    let updated = null;
    const next = get().records.map(record => {
      if (record.id !== id) return record;
      if (!isReservationHeld(record)) {
        updated = record;
        return record;
      }
      updated = {
        ...record,
        status: 'CANCELLED'
      };
      return updated;
    });
    persist(next);
    set({
      records: next
    });
    return updated;
  }
}));
