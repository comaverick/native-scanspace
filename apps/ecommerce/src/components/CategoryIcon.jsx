import React from 'react';
import { Archive, Bolt, Cable, Drill, Faucet, Grid2x2, Hammer, HardHat, LayoutGrid, PaintRoller, Plug, RulerDimensionLine, ShelvingUnit, Sofa, Table2, Toolbox, Zap } from 'lucide-react-native';
import { useShopTheme } from '@/hooks/use-shop-theme';

const CATEGORY_GLYPHS = {
  Tools: Hammer,
  'Hand Tools': Hammer,
  'Power Tools': Drill,
  Paint: PaintRoller,
  Flooring: Grid2x2,
  Fasteners: Bolt,
  Electrical: Zap,
  Plumbing: Faucet,
  Hardware: Toolbox,
  Safety: HardHat
};

// Goods without a photo are drawn as what they are, as on the staff site.
const PRODUCT_GLYPHS = {
  'prod-laser-measure': RulerDimensionLine,
  'prod-elec-wire': Cable,
  'prod-elec-outlet': Plug,
  'prod-obj-shelving': ShelvingUnit,
  'prod-obj-workbench': Toolbox,
  'prod-obj-cabinet': Archive,
  'prod-obj-sofa': Sofa,
  'prod-obj-table': Table2
};

/** A line drawing for a product, or for its category. */
export function CategoryIcon({ category, productId, size = 22, color, strokeWidth = 1.5 }) {
  const { colors } = useShopTheme();
  const Glyph = PRODUCT_GLYPHS[productId] || CATEGORY_GLYPHS[category] || LayoutGrid;
  return <Glyph size={size} color={color || colors.ink} strokeWidth={strokeWidth} />;
}
