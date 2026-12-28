import React, { useState } from 'react';
import { Platform } from 'react-native';
import { Stack } from 'expo-router';
import { pageTurn } from '@/components/PageTurn';
import { hasLiquidGlass } from '@/components/ui/GlassSurface';
import { Type } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';

/**
 * The stack of screens inside every tab. The iPhone draws large titles that shrink on scrolling, with its own glass
 * (iOS 26 and later) or blur (16.4 to 18); Android gets a plain header, and a browser WebTopBar.
 */
export function TabStackLayout({
  tab,
  initialRouteName,
  children
}) {
  const {
    colors
  } = useShopTheme();
  const isIOS = Platform.OS === 'ios';
  const [layout] = useState(() => pageTurn(tab));
  return <Stack initialRouteName={initialRouteName} screenLayout={layout} screenOptions={{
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
    headerTintColor: isIOS ? colors.link : colors.ink,
    headerTitleStyle: {
      fontFamily: Type.headline.fontFamily,
      fontWeight: '600',
      fontSize: isIOS ? 17 : 20,
      color: colors.ink
    },
    headerLargeTitleStyle: {
      fontFamily: Type.largeTitle.fontFamily,
      fontWeight: '600',
      fontSize: 34,
      color: colors.ink
    },
    contentStyle: {
      backgroundColor: colors.background
    }
  }}>
      {children}
    </Stack>;
}
