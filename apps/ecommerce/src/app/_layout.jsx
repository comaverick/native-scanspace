import React, { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { AskDialog } from '@/components/AskDialog';
import { CartModal } from '@/components/CartModal';
import { pageTurn } from '@/components/PageTurn';
import { hasLiquidGlass } from '@/components/ui/GlassSurface';
import { useScanSpaceStore } from '@/features/scanspace/store';
import { Type } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { useStoreAppearance } from '@/store/appearanceStore';
import { useReservationCart } from '@/store/cartStore';
import { isShopOnline } from '@/lib/shopApi';
import { addFontOnWeb, inExpoGo, loadFontInExpoGo, loadIconsOnWeb } from '@/lib/webFont';
import { useReservationsStore } from '@/store/reservationsStore';

const turnPage = pageTurn();

void SplashScreen.preventAutoHideAsync();
addFontOnWeb();
loadIconsOnWeb();

function RootNavigator() {
  const {
    scheme,
    colors
  } = useShopTheme();
  const isIOS = Platform.OS === 'ios';
  const navTheme = scheme === 'dark' ? {
    ...DarkTheme,
    colors: {
      ...DarkTheme.colors,
      background: colors.background,
      card: colors.surface,
      text: colors.ink,
      border: colors.line,
      primary: colors.accent
    }
  } : {
    ...DefaultTheme,
    colors: {
      ...DefaultTheme.colors,
      background: colors.background,
      card: colors.surface,
      text: colors.ink,
      border: colors.line,
      primary: colors.accent
    }
  };
  return <ThemeProvider value={navTheme}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <Stack screenLayout={turnPage} screenOptions={{
      headerShown: false,
      // the app stands upright; only the room view turns with the phone (app.json allows both)
      orientation: 'portrait',
      contentStyle: {
        backgroundColor: colors.background
      }
    }}>
        <Stack.Screen name="(tabs)" />
        <Stack.Screen name="product/[id]" options={{
        headerShown: true,
        title: '',
        headerTransparent: isIOS,
        headerBlurEffect: isIOS && !hasLiquidGlass ? 'systemChromeMaterial' : undefined,
        headerShadowVisible: false,
        headerBackButtonDisplayMode: 'minimal',
        headerTintColor: colors.ink,
        headerTitleStyle: isIOS ? undefined : {
          ...Type.headline,
          color: colors.ink
        },
        headerStyle: isIOS ? undefined : {
          backgroundColor: colors.background
        }
      }} />
        <Stack.Screen name="scanspace/scanner" options={{
        gestureEnabled: false
      }} />
        <Stack.Screen name="scanspace/processing" options={{
        gestureEnabled: false
      }} />
        <Stack.Screen name="scanspace/review" />
        <Stack.Screen name="scanspace/editor" options={{
        gestureEnabled: false,
        orientation: 'default'
      }} />
        <Stack.Screen name="scanspace/scan-result" options={{
        gestureEnabled: false
      }} />
      </Stack>
      <CartModal />
      {Platform.OS === 'web' ? <AskDialog /> : null}
    </ThemeProvider>;
}

export default function RootLayout() {
  const hydrateAppearance = useStoreAppearance(s => s.hydrate);
  const hydrateCart = useReservationCart(s => s.hydrate);
  const hydrateReservations = useReservationsStore(s => s.hydrate);
  const syncShop = useReservationsStore(s => s.sync);
  const hydrateScanSpace = useScanSpaceStore(s => s.hydrate);
  const [storesReady, setStoresReady] = useState(false);

  useEffect(() => {
    Promise.all([hydrateAppearance(), hydrateCart(), hydrateReservations(), hydrateScanSpace(), loadFontInExpoGo()]).finally(() => {
      setStoresReady(true);
    });
  }, [hydrateAppearance, hydrateCart, hydrateReservations, hydrateScanSpace]);

  // Stock and pickup statuses change at the branches, so they are read again now and then, and on coming back.
  useEffect(() => {
    if (!storesReady || !isShopOnline) return;
    void syncShop();
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void syncShop();
    }, 60000);
    const watch = AppState.addEventListener('change', state => {
      if (state === 'active') void syncShop();
    });
    return () => {
      clearInterval(timer);
      watch.remove();
    };
  }, [storesReady, syncShop]);

  useEffect(() => {
    if (storesReady) void SplashScreen.hideAsync();
  }, [storesReady]);

  // (text drawn before the font has come would keep the phone's own)
  if (inExpoGo && !storesReady) return null;

  return <SafeAreaProvider>
      <RootNavigator />
    </SafeAreaProvider>;
}
