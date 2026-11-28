import { create } from 'zustand';
import { getBranchById, getBranchStock, STORE_PRODUCTS } from '@/data/catalog';
import { randomUuid } from '@/lib/crypto';
import { storageGet, storageSet } from '@/lib/storage';

const STORAGE_KEY = 'customer:local-reservations-v1';

export function isReservationHeld(reservation) {
  return ['ACTIVE', 'READY_FOR_PICKUP'].includes(reservation.status) && new Date(reservation.expiresAt).getTime() > Date.now();
}

export function computeReservedStockMap(records) {
  const map = {};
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
  createReservation: input => {
    const branch = getBranchById(input.branchId);
    if (!branch) {
      throw new Error('Choose a valid pickup branch.');
    }
    if (!input.customerName.trim()) {
      throw new Error('Enter a pickup name.');
    }
    const pickupMs = new Date(input.pickupAt).getTime();
    if (!Number.isFinite(pickupMs) || pickupMs <= Date.now()) {
      throw new Error('Choose a pickup time in the future (Philippine time).');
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
  cancelReservation: id => {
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
