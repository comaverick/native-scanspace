import React from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { useShopTheme } from '@/hooks/use-shop-theme';

const room = require('@/assets/store/scanspace-room-feature.webp');
const wall = require('@/assets/store/room-wall.webp');
const light = require('@/assets/store/room-wall-light.webp');

/** A living room with its wall in any paint colour: the wall's shape in that colour, and its own light and shadow over it. */
export function PaintedRoom({ color, label, lift = 0, style }) {
  const { isDark } = useShopTheme();
  return <View style={[styles.frame, style]} accessible accessibilityRole="image" accessibilityLabel={label}>
      <View style={[styles.room, { marginTop: `${-lift}%` }]}>
        <Image source={room} style={styles.layer} />
        <Image source={wall} tintColor={color} style={styles.layer} />
        <Image source={light} style={styles.layer} />
      </View>
      {isDark ? <View pointerEvents="none" style={styles.dim} /> : null}
    </View>;
}

const styles = StyleSheet.create({
  frame: { overflow: 'hidden', backgroundColor: '#b9b2a6' },
  room: { width: '100%', aspectRatio: 760 / 912 },
  layer: { position: 'absolute', width: '100%', height: '100%' },
  dim: { ...StyleSheet.absoluteFill, backgroundColor: 'rgba(22, 21, 20, 0.14)' }
});
