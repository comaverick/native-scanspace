import React, { useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold } from '@expo-google-fonts/inter';
import { CartModal } from '@/components/CartModal';
import { hasLiquidGlass } from '@/components/ui/GlassSurface';
import { useScanSpaceStore } from '@/features/scanspace/store';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { useStoreAppearance } from '@/store/appearanceStore';
import { useReservationCart } from '@/store/cartStore';
import { isShopOnline } from '@/lib/shopApi';
import { addInterOnWeb, loadIconsOnWeb } from '@/lib/webFont';
import { useReservationsStore } from '@/store/reservationsStore';

void SplashScreen.preventAutoHideAsync();
addInterOnWeb();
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
      <Stack screenOptions={{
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
          color: colors.ink,
          fontFamily: 'Inter_600SemiBold',
          fontWeight: '600',
          fontSize: 17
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
    </ThemeProvider>;
}

export default function RootLayout() {
  const hydrateAppearance = useStoreAppearance(s => s.hydrate);
  const hydrateCart = useReservationCart(s => s.hydrate);
  const hydrateReservations = useReservationsStore(s => s.hydrate);
  const syncShop = useReservationsStore(s => s.sync);
  const hydrateScanSpace = useScanSpaceStore(s => s.hydrate);
  const [storesReady, setStoresReady] = useState(false);

  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold
  });

  useEffect(() => {
    Promise.all([hydrateAppearance(), hydrateCart(), hydrateReservations(), hydrateScanSpace()]).finally(() => {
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
    if (storesReady && (fontsLoaded || fontError)) {
      void SplashScreen.hideAsync();
    }
  }, [storesReady, fontsLoaded, fontError]);

  return <SafeAreaProvider>
      <RootNavigator />
    </SafeAreaProvider>;
}
