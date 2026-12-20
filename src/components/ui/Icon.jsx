import React from 'react';
import { Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { SymbolView } from 'expo-symbols';

/**
 * Renders an authentic Apple SF Symbol on iOS (supporting hierarchical rendering,
 * weights, scale, and SF Symbol animations) and falls back to refined Ionicons elsewhere.
 */
export function Icon({
  sf,
  ion,
  size = 20,
  color,
  weight = 'medium',
  type = 'hierarchical',
  scale = 'medium',
  colors,
  animationSpec,
  style
}) {
  if (Platform.OS === 'ios' && sf) {
    return <SymbolView name={sf} size={size} tintColor={color} colors={colors} weight={weight} type={type} scale={scale} resizeMode="scaleAspectFit" animationSpec={animationSpec} style={[{
      width: size,
      height: size
    }, style]} fallback={<Ionicons name={ion || 'ellipse-outline'} size={size} color={color} style={style} />} />;
  }
  return <Ionicons name={ion || 'ellipse-outline'} size={size} color={color} style={style} />;
}
