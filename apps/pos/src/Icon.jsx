import { CalendarDays,
  ArrowDown, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUp, Banknote, Bolt, Cable, Check, ChevronRight, ChevronsUpDown, Delete, Drill, Eye, EyeOff, Faucet, Grid2x2, Hammer, HardHat, LayoutDashboard, LayoutGrid, LockKeyhole, Mail, Minus, Package, PaintRoller, Plug, Plus,
  LogOut, ReceiptText, RulerDimensionLine, Search, ScanBarcode, Settings, ShelvingUnit, ShoppingBag, ShoppingCart, Sofa, Store, Table2, Tag, Toolbox, Trash2, Truck, Users, X
} from 'lucide-react';

// Lucide's icons, by what they stand for here. Size and stroke are set once, in styles.css.
const ICONS = {
  search: Search,
  scan: ScanBarcode,
  back: ArrowLeft,
  day: CalendarDays,
  forward: ArrowRight,
  up: ArrowUp,
  down: ArrowDown,
  erase: Delete,
  check: Check,
  branch: Store,
  plus: Plus,
  minus: Minus,
  trash: Trash2,
  chevron: ChevronRight,
  switch: ChevronsUpDown,
  close: X,
  leave: LogOut,
  show: Eye,
  hide: EyeOff,
  email: Mail,
  password: LockKeyhole,
  dashboard: LayoutDashboard,
  all: LayoutGrid,
  sell: ShoppingCart,
  orders: ShoppingBag,
  receipts: ReceiptText,
  cash: Banknote,
  stock: Package,
  transfers: ArrowLeftRight,
  purchasing: Truck,
  products: Tag,
  staff: Users,
  settings: Settings,
  // What a product without a photo shows
  electrical: Plug,
  fasteners: Bolt,
  flooring: Grid2x2,
  handTools: Hammer,
  hardware: Toolbox,
  measure: RulerDimensionLine,
  paint: PaintRoller,
  plumbing: Faucet,
  powerTools: Drill,
  safety: HardHat,
  shelves: ShelvingUnit,
  sofa: Sofa,
  table: Table2,
  wire: Cable
};

export function Icon({ name }) {
  const Shape = ICONS[name];
  return <Shape className="icon" aria-hidden="true" />;
}
