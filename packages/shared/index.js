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

/** "Claw Hammer · 16 oz" is the product and its size, so a list can show each on its own line. */
export function splitName(name) {
  const [, title, size, bracket] = name.match(/^(.*?)(?: · (.*)| \(([^()]*)\))?$/);
  return { title, detail: size || bracket || '' };
}

export function formatDateTime(iso) {
  return new Date(iso).toLocaleString('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });
}

/** Today in the Philippines, as 2026-12-31. `daysAgo` goes back from there. */
export function manilaDay(daysAgo = 0) {
  return new Date(Date.now() + 8 * 3600e3 - daysAgo * 86400e3).toISOString().slice(0, 10);
}

/** The staff system's database calls. `rpc(name, args)` returns the result or throws an Error with a message to show. */
export function createShopApi(rpc) {
  return {
    me: () => rpc('pos_me'),
    switchBranch: branch => rpc('pos_switch_branch', { p_branch: branch }),

    products: () => rpc('pos_products'),
    // With orderId it is the pickup of a reservation, and the items come from the order.
    // payment is cash, gcash or card. Cash needs `cash`, the others `reference`.
    recordSale: ({ saleId, items = null, cash = 0, total, orderId = null, payment = 'cash', reference = '' }) =>
      rpc('pos_record_sale', {
        p_sale_id: saleId, p_items: items, p_cash: cash, p_total: total, p_order_id: orderId, p_payment: payment, p_reference: reference
      }),
    sales: ({ day = null, search = '' } = {}) => rpc('pos_sales', { p_day: day, p_search: search }),
    sale: id => rpc('pos_sale', { p_sale_id: id }),
    refund: ({ refundId, saleId, items, reason, restock, method = 'cash' }) =>
      rpc('pos_refund', {
        p_refund_id: refundId, p_sale_id: saleId, p_items: items, p_reason: reason, p_restock: restock, p_method: method
      }),
    cash: () => rpc('pos_cash'),
    countCash: ({ id, counted, leftIn, note = '' }) =>
      rpc('pos_count_cash', { p_count_id: id, p_counted: counted, p_left_in: leftIn, p_note: note }),

    adjustStock: ({ requestId, productId, reason, quantity, note }) =>
      rpc('pos_adjust_stock', {
        p_request_id: requestId, p_product_id: productId, p_reason: reason, p_quantity: quantity, p_note: note
      }),
    movements: productId => rpc('pos_movements', { p_product_id: productId }),

    orders: () => rpc('pos_orders'),
    updateOrder: (id, status) => rpc('pos_update_order', { p_order_id: id, p_status: status }),

    transfers: () => rpc('pos_transfers'),
    requestTransfer: ({ id, from, items, note = '' }) =>
      rpc('pos_request_transfer', { p_transfer_id: id, p_from_branch: from, p_items: items, p_note: note }),
    updateTransfer: (id, status, items = null) =>
      rpc('pos_update_transfer', { p_transfer_id: id, p_status: status, p_items: items }),

    purchases: () => rpc('pos_purchases'),
    saveSupplier: ({ id, name, contact, phone, active }) =>
      rpc('pos_save_supplier', { p_id: id, p_name: name, p_contact: contact, p_phone: phone, p_active: active }),
    createPurchase: ({ id, supplierId, items, note = '' }) =>
      rpc('pos_create_purchase', { p_purchase_id: id, p_supplier_id: supplierId, p_items: items, p_note: note }),
    receivePurchase: ({ requestId, id, items }) =>
      rpc('pos_receive_purchase', { p_request_id: requestId, p_purchase_id: id, p_items: items }),
    closePurchase: id => rpc('pos_close_purchase', { p_purchase_id: id }),

    catalog: () => rpc('pos_catalog'),
    // `photo` is a data URL, null to take the photo away, or nothing to leave it as it is.
    saveProduct: (product, photo) => photo === undefined ? rpc('pos_save_product', { p_product: product })
      : rpc('pos_save_product_photo', { p_product: product, p_photo: photo }),
    photos: ids => rpc('shop_photos', { p_ids: ids }),
    saveBranch: ({ id, name, address, phone }) =>
      rpc('pos_save_branch', { p_id: id, p_name: name, p_address: address, p_phone: phone }),
    staff: () => rpc('pos_staff'),
    saveStaff: ({ email, name, role, branchId, active }) =>
      rpc('pos_save_staff', { p_email: email, p_name: name, p_role: role, p_branch: branchId, p_active: active }),

    report: ({ from, to, branch = null }) => rpc('pos_report', { p_from: from, p_to: to, p_branch: branch })
  };
}
