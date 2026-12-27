import { create } from 'zustand';
import { storageGet, storageRemove, storageSet } from '@/lib/storage';

const CART_STORAGE_KEY = 'customer:reservation-cart';
const BRANCH_STORAGE_KEY = 'customer:pickup-branch';
const DETAILS_STORAGE_KEY = 'customer:pickup-details';

function recalculate(items) {
  const updated = items.map(item => {
    const quantity = Math.max(1, Math.min(9999, Math.floor(Number(item.quantity) || 1)));
    const unitPrice = Number(item.unitPrice) || 0;
    return {
      ...item,
      quantity,
      unitPrice,
      total: Number((quantity * unitPrice).toFixed(2))
    };
  });
  return {
    items: updated,
    total: Number(updated.reduce((sum, item) => sum + item.total, 0).toFixed(2))
  };
}

function persistDraft(draft) {
  if (draft) {
    void storageSet(CART_STORAGE_KEY, JSON.stringify(draft));
  } else {
    void storageRemove(CART_STORAGE_KEY);
  }
}

export const useReservationCart = create((set, get) => ({
  draft: null,
  branchId: 'branch-makati',
  // Who picks it up, kept on this device for the next time
  pickupName: '',
  phone: '',
  open: false,
  hydrated: false,
  hydrate: async () => {
    let draft = null;
    try {
      const raw = await storageGet(CART_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && Array.isArray(parsed.items) && parsed.items.length > 0) {
        draft = {
          ...parsed,
          ...recalculate(parsed.items)
        };
      }
    } catch {
      draft = null;
    }
    const savedBranch = await storageGet(BRANCH_STORAGE_KEY);
    let details = {};
    try {
      details = JSON.parse(await storageGet(DETAILS_STORAGE_KEY)) || {};
    } catch {
      details = {};
    }
    set({
      pickupName: String(details.pickupName || '').slice(0, 100),
      phone: String(details.phone || '').slice(0, 30),
      draft,
      branchId: savedBranch !== null ? savedBranch : 'branch-makati',
      hydrated: true
    });
  },
  show: () => set({
    open: true
  }),
  close: () => set({
    open: false
  }),
  clear: () => {
    persistDraft(null);
    set({
      draft: null
    });
  },
  setBranchId: branchId => {
    void storageSet(BRANCH_STORAGE_KEY, branchId);
    set({
      branchId
    });
  },
  setPickupDetails: change => {
    const { pickupName, phone } = { ...get(), ...change };
    void storageSet(DETAILS_STORAGE_KEY, JSON.stringify({ pickupName, phone }));
    set({
      pickupName,
      phone
    });
  },
  setPickupSchedule: (pickupDate, pickupTime) => {
    const current = get().draft;
    if (!current?.items?.length) return;
    const updated = {
      ...current,
      pickupDate,
      pickupTime
    };
    persistDraft(updated);
    set({
      draft: updated
    });
  },
  completeReservation: submittedItems => {
    const current = get().draft;
    if (!current?.items) return;
    const items = current.items.map(item => ({
      ...item,
      quantity: item.quantity - (submittedItems.find(line => line.productId === item.productId)?.quantity || 0)
    })).filter(item => item.quantity > 0);
    const updated = items.length ? {
      ...current,
      ...recalculate(items)
    } : null;
    persistDraft(updated);
    set({
      draft: updated
    });
  },
  addItem: (product, quantityToAdd = 1, openCart = true) => {
    get().addItems([{
      product,
      quantity: quantityToAdd
    }], openCart);
  },
  addItems: (additions, openCart = true) => {
    if (!additions.length) return;
    const current = get().draft;
    const items = Array.isArray(current?.items) ? [...current.items] : [];
    for (const {
      product,
      quantity = 1
    } of additions) {
      const qty = Math.max(1, Math.floor(Number(quantity) || 1));
      const index = items.findIndex(item => item.productId === product.id);
      if (index >= 0) {
        items[index] = {
          ...items[index],
          name: product.name,
          unitPrice: product.price,
          unit: product.unit ?? items[index].unit,
          quantity: Number(items[index].quantity || 0) + qty
        };
      } else {
        items.push({
          productId: product.id,
          name: product.name,
          quantity: qty,
          unitPrice: product.price,
          unit: product.unit,
          total: product.price * qty
        });
      }
    }
    const updated = {
      ...(current || {}),
      ...recalculate(items),
      canAdd: false
    };
    persistDraft(updated);
    set(state => ({
      draft: updated,
      open: openCart ? true : state.open
    }));
  },
  changeQuantity: (productId, quantity) => {
    const current = get().draft;
    if (!Array.isArray(current?.items)) return;
    const items = current.items.filter(item => item.productId !== productId || quantity > 0).map(item => item.productId === productId ? {
      ...item,
      quantity
    } : item);
    const updated = items.length ? {
      ...current,
      ...recalculate(items),
      canAdd: false
    } : null;
    persistDraft(updated);
    set({
      draft: updated
    });
  }
}));

export function acceptScanSpaceCart(validatedDraft) {
  if (!validatedDraft.canAdd || !validatedDraft.items?.length) {
    throw new Error('No validated items to add.');
  }
  const branchId = validatedDraft.branch?._id;
  if (branchId) {
    useReservationCart.getState().setBranchId(branchId);
  }
  useReservationCart.getState().addItems(validatedDraft.items.map(item => ({
    product: {
      id: item.productId,
      name: item.name,
      price: item.unitPrice,
      unit: item.unit
    },
    quantity: item.quantity
  })), true);
  return 'Materials added to your reservation cart.';
}
