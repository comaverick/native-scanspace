import React from 'react';
import { MaterialCommunityIcons } from '@expo/vector-icons';

const CATEGORY_ICON_MAP = {
  Tools: 'hammer',
  'Hand Tools': 'hammer',
  'Power Tools': 'hammer-wrench',
  Paint: 'format-paint',
  Flooring: 'floor-plan',
  Electrical: 'lightning-bolt',
  Plumbing: 'water',
  Hardware: 'wrench',
  Fasteners: 'screw-flat-top',
  Safety: 'hard-hat'
};

export function CategoryIcon({
  category,
  size = 24,
  color
}) {
  const name = category && CATEGORY_ICON_MAP[category] || 'view-grid-outline';
  return <MaterialCommunityIcons name={name} size={size} color={color} />;
}
