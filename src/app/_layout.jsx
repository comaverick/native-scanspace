import React, { useEffect } from 'react';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { CartModal } from '@/components/CartModal';
import { useScanSpaceStore } from '@/features/scanspace/store';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { useStoreAppearance } from '@/store/appearanceStore';
import { useReservationCart } from '@/store/cartStore';
import { useReservationsStore } from '@/store/reservationsStore';

void SplashScreen.preventAutoHideAsync();

function RootNavigator() {
  const {
    scheme,
    colors
  } = useShopTheme();
  const navTheme = scheme === 'dark' ? {
    ...DarkTheme,
    colors: {
      ...DarkTheme.colors,
      background: colors.background,
      card: colors.tabBarBg,
      text: colors.ink,
      border: colors.line,
      primary: colors.accent
    }
  } : {
    ...DefaultTheme,
    colors: {
      ...DefaultTheme.colors,
      background: colors.background,
      card: colors.tabBarBg,
      text: colors.ink,
      border: colors.line,
      primary: colors.accent
    }
  };
  return <ThemeProvider value={navTheme}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack screenOptions={{
      headerShown: false
    }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="product/[id]" />
        <Stack.Screen name="scanspace/scanner" />
        <Stack.Screen name="scanspace/review" />
        <Stack.Screen name="scanspace/editor" />
        <Stack.Screen name="scanspace/scan-result" />
      </Stack>
      <CartModal />
    </ThemeProvider>;
}

export default function RootLayout() {
  const hydrateAppearance = useStoreAppearance(s => s.hydrate);
  const hydrateCart = useReservationCart(s => s.hydrate);
  const hydrateReservations = useReservationsStore(s => s.hydrate);
  const hydrateScanSpace = useScanSpaceStore(s => s.hydrate);
  useEffect(() => {
    Promise.all([hydrateAppearance(), hydrateCart(), hydrateReservations(), hydrateScanSpace()]).finally(() => {
      void SplashScreen.hideAsync();
    });
  }, [hydrateAppearance, hydrateCart, hydrateReservations, hydrateScanSpace]);
  return <SafeAreaProvider>
      <RootNavigator />
    </SafeAreaProvider>;
}
