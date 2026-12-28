import React, { useEffect } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { Stack } from 'expo-router';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import BrightnessAutoIcon from '@expo/material-symbols/brightness_auto.xml';
import ContrastIcon from '@expo/material-symbols/contrast.xml';
import DarkModeIcon from '@expo/material-symbols/dark_mode.xml';
import LightModeIcon from '@expo/material-symbols/light_mode.xml';
import SearchIcon from '@expo/material-symbols/search.xml';
import ShoppingCartIcon from '@expo/material-symbols/shopping_cart.xml';
import { GlassSurface, hasLiquidGlass } from '@/components/ui/GlassSurface';
import { Icon } from '@/components/ui/Icon';
import { EASE_OUT } from '@/components/ui/Moves';
import { WebTopBar } from '@/components/WebTopBar';
import { useCartCount } from '@/hooks/use-counts';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useStoreAppearance } from '@/store/appearanceStore';
import { useReservationCart } from '@/store/cartStore';

const MELT = 420;

/**
 * The iPhone's magnifying glass. The phone puts a button into its bar, or takes one out, in one jump. So this one is always
 * there: unseen at first, and once the search field has gone under the bar it comes up from it, while its glass forms.
 */
function MeltingSearch({ shown, onPress }) {
  const { colors } = useShopTheme();
  const there = useSharedValue(shown ? 1 : 0);
  useEffect(() => {
    there.set(withTiming(shown ? 1 : 0, { duration: MELT, easing: EASE_OUT }));
  }, [there, shown]);
  // (the glass itself must not be see-through, so only what lies on it fades)
  const come = useAnimatedStyle(() => ({ transform: [{ translateY: (1 - there.get()) * 16 }, { scale: 0.7 + 0.3 * there.get() }] }));
  const fade = useAnimatedStyle(() => ({ opacity: there.get() }));
  const sign = <Animated.View style={fade}><Icon sf="magnifyingglass" size={21} strokeWidth={1.9} color={colors.ink} /></Animated.View>;
  return <Animated.View pointerEvents={shown ? 'auto' : 'none'} accessibilityElementsHidden={!shown} style={come}>
      <Pressable onPress={onPress} hitSlop={6} accessibilityRole="button" accessibilityLabel="Search">
        {hasLiquidGlass ? <GlassSurface interactive glassStyle={{ style: shown ? 'regular' : 'none', animate: true, animationDuration: MELT / 1000 }} style={styles.melting}>{sign}</GlassSurface>
          : <View style={styles.melting}>{sign}</View>}
      </Pressable>
    </Animated.View>;
}

/**
 * The top of a tab: its title or the logo on the left, light or dark and the bag on the right. The phone draws these itself;
 * a browser gets WebTopBar. `over` lays it on the page itself until the page has `scrolled`. With `onSearch` a phone gets
 * a magnifying glass too, once `searching`.
 */
export function HeaderActions({ left, title, over = false, scrolled, onSearch, searching = false }) {
  const { colors } = useShopTheme();
  const appearance = useStoreAppearance(s => s.appearance);
  const setAppearance = useStoreAppearance(s => s.setAppearance);
  const showCart = useReservationCart(s => s.show);
  const cartCount = useCartCount();

  function selectAppearance(mode) {
    haptics.select();
    setAppearance(mode);
  }
  function openCart() {
    haptics.tap();
    showCart();
  }

  if (Platform.OS === 'web') {
    return <Stack.Screen options={{ title: title || 'Multirays', headerTransparent: over, header: () => <WebTopBar title={title} left={left} over={over} scrolled={scrolled} /> }} />;
  }

  const appearanceSf = appearance === 'light' ? 'sun.max' : appearance === 'dark' ? 'moon' : 'circle.lefthalf.filled';
  const appearanceMd = appearance === 'light' ? LightModeIcon : appearance === 'dark' ? DarkModeIcon : ContrastIcon;

  return <>
      {left ? <Stack.Screen options={{
        title: '',
        headerLargeTitleEnabled: false,
        headerLargeTitle: false,
        ...(Platform.OS === 'android' ? {
          headerTitle: () => null,
          ...(over ? { headerTransparent: true, headerStyle: { backgroundColor: scrolled ? colors.background : 'transparent' } } : {}),
          headerLeft: () => <View style={styles.nativeLeftWrap}>{left}</View>
        } : {})
      }} /> : null}
      {left && Platform.OS === 'ios' ? <Stack.Toolbar placement="left">
          <Stack.Toolbar.View hidesSharedBackground>
            {left}
          </Stack.Toolbar.View>
        </Stack.Toolbar> : null}
      <Stack.Toolbar placement="right" tintColor={colors.ink}>
        {onSearch && Platform.OS === 'ios' ? <Stack.Toolbar.View hidesSharedBackground><MeltingSearch shown={searching} onPress={onSearch} /></Stack.Toolbar.View> : null}
        {onSearch && Platform.OS === 'android' ? <Stack.Toolbar.Button hidden={!searching} icon={SearchIcon} onPress={onSearch} accessibilityLabel="Search" /> : null}
        <Stack.Toolbar.Menu icon={process.env.EXPO_OS === 'ios' ? appearanceSf : appearanceMd} accessibilityLabel="Appearance">
            <Stack.Toolbar.Menu inline title="Appearance">
              <Stack.Toolbar.MenuAction icon={process.env.EXPO_OS === 'ios' ? 'iphone' : BrightnessAutoIcon} isOn={appearance === 'system'} onPress={() => selectAppearance('system')}>
                System
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction icon={process.env.EXPO_OS === 'ios' ? 'sun.max' : LightModeIcon} isOn={appearance === 'light'} onPress={() => selectAppearance('light')}>
                Light
              </Stack.Toolbar.MenuAction>
              <Stack.Toolbar.MenuAction icon={process.env.EXPO_OS === 'ios' ? 'moon' : DarkModeIcon} isOn={appearance === 'dark'} onPress={() => selectAppearance('dark')}>
                Dark
              </Stack.Toolbar.MenuAction>
            </Stack.Toolbar.Menu>
          </Stack.Toolbar.Menu>
        <Stack.Toolbar.Button icon={process.env.EXPO_OS === 'ios' ? 'bag' : ShoppingCartIcon} onPress={openCart} accessibilityLabel={`Your bag, ${cartCount} items`}>
          {cartCount > 0 ? <Stack.Toolbar.Badge style={{
          backgroundColor: colors.tool,
          color: colors.onTool
        }}>{cartCount > 99 ? '99+' : String(cartCount)}</Stack.Toolbar.Badge> : null}
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
    </>;
}

const styles = StyleSheet.create({
  melting: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  nativeLeftWrap: { marginLeft: 4, justifyContent: 'center' }
});
