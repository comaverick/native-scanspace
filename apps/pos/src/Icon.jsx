// Simple line icons, drawn to match the text beside them. Always decorative: the control they sit in carries the name.
const PATHS = {
  search: 'M10.5 4a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM15.3 15.3 20 20',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  trash: 'M5 7h14M10 7V4.5h4V7M7 7l.8 12.5h8.4L17 7M10.3 10.5v5.5M13.7 10.5v5.5',
  chevron: 'm9.5 5.5 6.5 6.5-6.5 6.5',
  close: 'M6 6l12 12M18 6 6 18',
  dashboard: 'M5 20v-7M12 20V4M19 20v-11',
  sell: 'M4 5h2.2l2 10h9.6L20 8H7M9.5 19.5h.01M16.5 19.5h.01',
  orders: 'M6 8h12l1 12H5L6 8ZM9 10.5V7a3 3 0 0 1 6 0v3.5',
  receipts: 'M6 3.5v17l2-1.4 2 1.4 2-1.4 2 1.4 2-1.4 2 1.4v-17l-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4ZM9 9.5h6M9 13.5h6',
  cash: 'M3 7h18v10H3zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5ZM6 12h.01M18 12h.01',
  stock: 'M12 3.5 4.5 7.5v9l7.5 4 7.5-4v-9L12 3.5ZM4.5 7.5l7.5 4 7.5-4M12 11.5v9',
  transfers: 'M5 8.5h13M14.5 5 18 8.5 14.5 12M19 15.5H6M9.5 12 6 15.5 9.5 19',
  purchasing: 'M3 6.5h11v10H3zM14 10h4l3 3.2v3.3h-7M7.5 19a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6ZM17.5 19a1.8 1.8 0 1 0 0-3.6 1.8 1.8 0 0 0 0 3.6Z',
  products: 'M4 4.5h7.5l8.5 8.5-7 7-9-9V4.5ZM8 8.5h.01',
  staff: 'M9 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2.8 19.5c.4-3.4 3-5.2 6.2-5.2s5.8 1.8 6.2 5.2M16 5a3.3 3.3 0 0 1 0 6.3M17.6 14.6c2.1.6 3.4 2.3 3.7 4.9'
};

export function Icon({ name }) {
  return <svg className="icon" viewBox="0 0 24 24" aria-hidden="true"><path d={PATHS[name]} /></svg>;
}
