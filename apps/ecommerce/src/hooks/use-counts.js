import { useReservationCart } from '@/store/cartStore';
import { isReservationHeld, useReservationsStore } from '@/store/reservationsStore';

/** How many things are in the bag. */
export function useCartCount() {
  return useReservationCart(s => s.draft?.items?.reduce((total, item) => total + Number(item.quantity || 0), 0) || 0);
}

/** How many pickups wait at a branch. */
export function usePickupCount() {
  return useReservationsStore(s => s.records).filter(isReservationHeld).length;
}
