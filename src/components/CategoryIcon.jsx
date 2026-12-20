import React from 'react';
import {
  Bolt,
  Drill,
  Droplet,
  Grid2x2,
  Hammer,
  LayoutGrid,
  PaintRoller,
  ShieldCheck,
  Wrench,
  Zap
} from 'lucide-react-native';
import { useShopTheme } from '@/hooks/use-shop-theme';

const CATEGORY_GLYPHS = {
  Tools: Hammer,
  'Hand Tools': Hammer,
  'Power Tools': Drill,
  Paint: PaintRoller,
  Flooring: Grid2x2,
  Fasteners: Bolt,
  Electrical: Zap,
  Plumbing: Droplet,
  Hardware: Wrench,
  Safety: ShieldCheck
};

/**
 * Quiet monochrome Lucide hardware category icons with unified 1.5 stroke weight.
 */
export function CategoryIcon({
  category,
  size = 22,
  color,
  strokeWidth = 1.5
}) {
  const {
    colors
  } = useShopTheme();
  const Glyph = (category && CATEGORY_GLYPHS[category]) || LayoutGrid;
  return <Glyph size={size} color={color || colors.ink} strokeWidth={strokeWidth} />;
}
