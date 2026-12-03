import React from 'react';
import { Platform } from 'react-native';
import { Stack } from 'expo-router';
import { hasLiquidGlass } from '@/components/ui/GlassSurface';
import { useShopTheme } from '@/hooks/use-shop-theme';

/**
 * Shared native Stack navigator used inside every NativeTabs tab.
 * Gives iOS large-title headers that collapse on scroll with native Liquid Glass
 * (iOS 26+) or translucent chrome blur (iOS 16.4–18), and clean Material headers on Android.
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
    headerTintColor: colors.accent,
    headerTitleStyle: isIOS ? undefined : {
      color: colors.ink,
      fontWeight: '700'
    },
    contentStyle: {
      backgroundColor: colors.background
    }
  }}>
      {children}
    </Stack>;
}
