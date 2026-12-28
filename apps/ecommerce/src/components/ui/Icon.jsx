import React from 'react';
import {
  ArrowRight,
  Box,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleX,
  Clock,
  Ellipsis,
  FileText,
  LayoutGrid,
  MapPin,
  Minus,
  Move,
  Package,
  Plus,
  Ruler,
  Scan,
  Search,
  ShieldCheck,
  ShoppingBag,
  Store,
  Trash,
  X
} from 'lucide-react-native';

const ICON_MAP = {
  // Search
  magnifyingglass: Search,
  search: Search,
  'search-outline': Search,
  // Location
  'mappin.and.ellipse': MapPin,
  location: MapPin,
  'location-outline': MapPin,
  // Navigation & arrows
  'chevron.right': ChevronRight,
  'chevron-forward': ChevronRight,
  'chevron.down': ChevronDown,
  'chevron-down': ChevronDown,
  'arrow.right': ArrowRight,
  'arrow-forward': ArrowRight,
  'arrow.up.and.down.and.arrow.left.and.right': Move,
  'move-outline': Move,
  // Actions & quantity
  plus: Plus,
  add: Plus,
  minus: Minus,
  remove: Minus,
  checkmark: Check,
  'checkmark.circle.fill': CircleCheck,
  'checkmark-circle': CircleCheck,
  'bag.fill.badge.checkmark': CircleCheck,
  xmark: X,
  close: X,
  'xmark.circle.fill': CircleX,
  'close-circle': CircleX,
  trash: Trash,
  'trash-outline': Trash,
  ellipsis: Ellipsis,
  'ellipsis-horizontal': Ellipsis,
  // Shopping & store
  bag: ShoppingBag,
  'bag.fill': ShoppingBag,
  'bag-outline': ShoppingBag,
  'bag-handle-outline': ShoppingBag,
  'bag.badge.plus': ShoppingBag,
  'bag-add-outline': ShoppingBag,
  clock: Clock,
  'clock.fill': Clock,
  'time-outline': Clock,
  storefront: Store,
  'storefront.fill': Store,
  'storefront-outline': Store,
  'checkmark.shield': ShieldCheck,
  'checkmark.shield.fill': ShieldCheck,
  'shield-checkmark-outline': ShieldCheck,
  // Spatial, geometry & files (also supports shared usage from ScanSpace tab)
  viewfinder: Scan,
  scan: Scan,
  'scan-outline': Scan,
  'camera.viewfinder': Camera,
  'camera-outline': Camera,
  cube: Box,
  'cube.transparent': Box,
  'cube-outline': Box,
  shippingbox: Package,
  'shippingbox.fill': Package,
  'square.grid.2x2': LayoutGrid,
  'square.grid.2x2.fill': LayoutGrid,
  'square.split.2x2': LayoutGrid,
  'grid-outline': LayoutGrid,
  ruler: Ruler,
  'resize-outline': Ruler,
  doc: FileText,
  'document-outline': FileText
};

const WEIGHT_STROKE = {
  ultraLight: 1.2,
  thin: 1.3,
  light: 1.4,
  regular: 1.5,
  medium: 1.55,
  semibold: 1.7,
  bold: 1.85,
  heavy: 2.0,
  black: 2.1
};

/**
 * Unified Lucide icon component with crisp 1.5–1.7 stroke weight across iOS, Android, and Web.
 */
export function Icon({
  sf,
  ion,
  name,
  size = 18,
  color,
  weight = 'regular',
  strokeWidth,
  style
}) {
  const Glyph = ICON_MAP[name] || ICON_MAP[sf] || ICON_MAP[ion] || Circle;
  const stroke = strokeWidth ?? WEIGHT_STROKE[weight] ?? 1.55;
  return <Glyph size={size} color={color} strokeWidth={stroke} style={style} />;
}
