import React from 'react';
import { Image, StyleSheet } from 'react-native';
import { useShopTheme } from '@/hooks/use-shop-theme';

const logoSource = require('@/assets/store/anchor-hardware-logo.png');

export function BrandLogo({
  width = 152,
  style
}) {
  const {
    isDark
  } = useShopTheme();
  const height = Math.round(width * (62 / 184));
  return <Image source={logoSource} resizeMode="contain" accessibilityLabel="Anchor Hardware" style={[styles.logo, {
    width,
    height,
    tintColor: isDark ? '#fdfdfd' : undefined
  }, style]} />;
}

const styles = StyleSheet.create({
  logo: {
    alignSelf: 'flex-start'
  }
});
