// Used by the POS now, and by the customer app once it reads the same database.
// Prices are worked out in centavos, the way the database rounds them, so both always agree.

/** Price times quantity in centavos. Quantities have at most 3 decimals. */
export function lineCentavos(price, quantity) {
  const thousandths = Math.round(price * 100) * Math.round(quantity * 1000);
  return Math.floor((thousandths + 500) / 1000);
}

export function formatPrice(amount) {
  return `₱${Number(amount || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatDateTime(iso) {
  return new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });
}

/** The shop's database calls. `rpc(name, args)` returns the result or throws an Error with a message to show. */
export function createShopApi(rpc) {
  return {
    me: () => rpc('pos_me'),
    products: () => rpc('pos_products'),
    recordSale: ({ saleId, items, cash, total }) =>
      rpc('pos_record_sale', { p_sale_id: saleId, p_items: items, p_cash: cash, p_total: total }),
    adjustStock: ({ requestId, productId, reason, quantity, note }) =>
      rpc('pos_adjust_stock', {
        p_request_id: requestId, p_product_id: productId, p_reason: reason, p_quantity: quantity, p_note: note
      })
  };
}
