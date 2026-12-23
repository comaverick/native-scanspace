import { ArrowLeftRight, Banknote, ChevronRight, LayoutDashboard, Minus, Package, Plus, ReceiptText, Search, Settings, ShoppingBag, ShoppingCart, Tag, Trash2, Truck, Users, X } from 'lucide-react';

// Lucide's icons, by what they stand for here. Size and stroke are set once, in styles.css.
const ICONS = {
  search: Search,
  plus: Plus,
  minus: Minus,
  trash: Trash2,
  chevron: ChevronRight,
  close: X,
  dashboard: LayoutDashboard,
  sell: ShoppingCart,
  orders: ShoppingBag,
  receipts: ReceiptText,
  cash: Banknote,
  stock: Package,
  transfers: ArrowLeftRight,
  purchasing: Truck,
  products: Tag,
  staff: Users,
  settings: Settings
};

export function Icon({ name }) {
  const Shape = ICONS[name];
  return <Shape className="icon" aria-hidden="true" />;
}
