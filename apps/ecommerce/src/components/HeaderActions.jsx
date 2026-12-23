import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Stack } from 'expo-router';
import { Contrast, Moon, Search, ShoppingBag, Sun } from 'lucide-react-native';
import BrightnessAutoIcon from '@expo/material-symbols/brightness_auto.xml';
import ContrastIcon from '@expo/material-symbols/contrast.xml';
import DarkModeIcon from '@expo/material-symbols/dark_mode.xml';
import LightModeIcon from '@expo/material-symbols/light_mode.xml';
import ShoppingCartIcon from '@expo/material-symbols/shopping_cart.xml';
import { Fonts, Radii, Type } from '@/constants/theme';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useStoreAppearance } from '@/store/appearanceStore';
import { useReservationCart } from '@/store/cartStore';

function useCartCount() {
  const draft = useReservationCart(s => s.draft);
  return draft?.items?.reduce((total, item) => total + Number(item.quantity || 0), 0) || 0;
}

/**
 * Quiet right-hand header toolbar shared across tab screens:
 * - Native pull-down appearance menu (System / Light / Dark) + bag on iOS/Android
 * - Clean borderless icon triggers on Web (no repetitive icon boxes)
 */
export function HeaderActions({
  showAppearance = true,
  showSearch = false,
  onSearchPress,
  left,
  title,
  extra
}) {
  const { gutter } = usePage();
  const {
    colors
  } = useShopTheme();
  // Native screens have their own large title; a browser gets the same one here.
  const leftContent = left ?? (title && Platform.OS === 'web' ? <Text accessibilityRole="header" style={[Type.largeTitle, { color: colors.ink, fontSize: 28 }]}>{title}</Text> : null);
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
    const cycleAppearance = () => {
      const next = appearance === 'system' ? 'light' : appearance === 'light' ? 'dark' : 'system';
      selectAppearance(next);
    };
    const AppearanceGlyph = appearance === 'light' ? Sun : appearance === 'dark' ? Moon : Contrast;
    return <Stack.Screen options={{
      ...(leftContent ? {
        title: 'Multirays',
        headerTitle: () => null,
        headerLeft: () => <View style={[styles.webLeftWrap, { marginLeft: gutter }]}>{leftContent}</View>
      } : {}),
      headerRight: () => <View style={[styles.webRow, { marginRight: gutter - 8 }]}>
            {showSearch && onSearchPress ? <Pressable onPress={onSearchPress} accessibilityRole="search" accessibilityLabel="Search catalog" style={({
          pressed
        }) => [styles.webIconBtn, pressed && {
          opacity: 0.55
        }]}>
                <Search size={19} color={colors.muted} strokeWidth={1.6} />
              </Pressable> : null}
            {showAppearance && <Pressable onPress={cycleAppearance} accessibilityLabel="Switch appearance" style={({
          pressed
        }) => [styles.webIconBtn, pressed && {
          opacity: 0.55
        }]}>
                <AppearanceGlyph size={19} color={colors.muted} strokeWidth={1.6} />
              </Pressable>}
            <Pressable onPress={openCart} accessibilityLabel={`Reservation cart, ${cartCount} items`} style={({
          pressed
        }) => [styles.webBagBtn, pressed && {
          opacity: 0.6
        }]}>
              <ShoppingBag size={19} color={colors.ink} strokeWidth={1.6} />
              {cartCount > 0 ? <View style={[styles.webBadge, {
            backgroundColor: colors.accent
          }]}>
                  <Text style={[styles.webBadgeText, Type.tabular, {
              color: colors.onAccent,
              fontFamily: Fonts.sansBold
            }]}>
                    {cartCount > 99 ? '99+' : cartCount}
                  </Text>
                </View> : null}
            </Pressable>
          </View>
    }} />;
  }

  const appearanceSf = appearance === 'light' ? 'sun.max' : appearance === 'dark' ? 'moon' : 'circle.lefthalf.filled';
  const appearanceMd = appearance === 'light' ? LightModeIcon : appearance === 'dark' ? DarkModeIcon : ContrastIcon;

  return <>
      {leftContent ? <Stack.Screen options={{
        title: '',
        headerLargeTitleEnabled: false,
        headerLargeTitle: false,
        ...(Platform.OS === 'android' ? {
          headerTitle: () => null,
          headerLeft: () => <View style={styles.nativeLeftWrap}>{leftContent}</View>
        } : {})
      }} /> : null}
      {leftContent && Platform.OS === 'ios' ? <Stack.Toolbar placement="left">
          <Stack.Toolbar.View hidesSharedBackground>
            {leftContent}
          </Stack.Toolbar.View>
        </Stack.Toolbar> : null}
      <Stack.Toolbar placement="right" tintColor={colors.ink}>
        {extra}
        {showAppearance && <Stack.Toolbar.Menu icon={process.env.EXPO_OS === 'ios' ? appearanceSf : appearanceMd} accessibilityLabel="Appearance">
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
          </Stack.Toolbar.Menu>}
        <Stack.Toolbar.Button icon={process.env.EXPO_OS === 'ios' ? 'bag' : ShoppingCartIcon} onPress={openCart} accessibilityLabel={`Reservation cart, ${cartCount} items`}>
          {cartCount > 0 ? <Stack.Toolbar.Badge style={{
          backgroundColor: colors.accent,
          color: colors.onAccent
        }}>{cartCount > 99 ? '99+' : String(cartCount)}</Stack.Toolbar.Badge> : null}
        </Stack.Toolbar.Button>
      </Stack.Toolbar>
    </>;
}

const styles = StyleSheet.create({
  webLeftWrap: {
    justifyContent: 'center'
  },
  nativeLeftWrap: {
    marginLeft: 4,
    justifyContent: 'center'
  },
  webRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4
  },
  webIconBtn: {
    width: 36,
    height: 36,
    borderRadius: Radii.chip,
    alignItems: 'center',
    justifyContent: 'center'
  },
  webBagBtn: {
    width: 36,
    height: 36,
    borderRadius: Radii.chip,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative'
  },
  webBadge: {
    position: 'absolute',
    top: 2,
    right: 0,
    minWidth: 16,
    height: 16,
    borderRadius: Radii.pill,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center'
  },
  webBadgeText: {
    fontSize: 10,
    lineHeight: 12,
    fontWeight: '700'
  }
});
