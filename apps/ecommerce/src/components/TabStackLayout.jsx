import React from 'react';
import { Platform } from 'react-native';
import { Stack } from 'expo-router';
import { hasLiquidGlass } from '@/components/ui/GlassSurface';
import { useShopTheme } from '@/hooks/use-shop-theme';

/**
 * Shared native Stack navigator used inside every tab.
 * Gives iOS large-title headers that collapse on scroll with native Liquid Glass
 * (iOS 26+) or translucent chrome blur (iOS 16.4–18), and calm architectural headers on Android/Web.
 */
export function TabStackLayout({
  initialRouteName,
  children
}) {
  const {
    colors
  } = useShopTheme();
  const isIOS = Platform.OS === 'ios';
  return <Stack initialRouteName={initialRouteName} screenOptions={{
    headerLargeTitleEnabled: isIOS,
    headerTransparent: isIOS,
    headerBlurEffect: isIOS && !hasLiquidGlass ? 'systemChromeMaterial' : undefined,
    headerShadowVisible: false,
    headerLargeTitleShadowVisible: false,
    headerLargeStyle: isIOS ? {
      backgroundColor: 'transparent'
    } : undefined,
    headerStyle: isIOS ? undefined : {
      backgroundColor: colors.background
    },
    headerTintColor: isIOS ? colors.accent : colors.ink,
    headerTitleStyle: isIOS ? undefined : {
      color: colors.ink,
      fontFamily: 'Inter_600SemiBold',
      fontWeight: '600',
      fontSize: 18
    },
    contentStyle: {
      backgroundColor: colors.background
    }
  }}>
      {children}
    </Stack>;
}
