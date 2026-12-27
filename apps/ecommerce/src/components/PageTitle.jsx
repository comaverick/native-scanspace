import React from 'react';
import { StyleSheet, Text } from 'react-native';
import { Type } from '@/constants/theme';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';

/** The page's own title, where the bar above it has the menu instead: in a wide browser window. */
export function PageTitle({ children }) {
  const { colors } = useShopTheme();
  const { desktop } = usePage();
  return desktop ? <Text accessibilityRole="header" style={[Type.largeTitle, styles.title, { color: colors.ink }]}>{children}</Text> : null;
}

const styles = StyleSheet.create({ title: { paddingTop: 16 } });
