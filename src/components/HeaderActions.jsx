import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Stack } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import BrightnessAutoIcon from '@expo/material-symbols/brightness_auto.xml';
import ContrastIcon from '@expo/material-symbols/contrast.xml';
import DarkModeIcon from '@expo/material-symbols/dark_mode.xml';
import LightModeIcon from '@expo/material-symbols/light_mode.xml';
import ShoppingCartIcon from '@expo/material-symbols/shopping_cart.xml';
import { Radii } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useStoreAppearance } from '@/store/appearanceStore';
import { useReservationCart } from '@/store/cartStore';

function useCartCount() {
  const draft = useReservationCart(s => s.draft);
  return draft?.items?.reduce((total, item) => total + Number(item.quantity || 0), 0) || 0;
}

/**
 * Native Liquid Glass right-hand header toolbar shared across tab screens:
 * - Native pull-down appearance menu (System / Light / Dark)
 * - Cart button with live badge count
 * Falls back to headerRight buttons on Web.
 */
export function HeaderActions({
  showAppearance = true,
  extra
}) {
  const {
    colors
  } = useShopTheme();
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
    const webAppearanceIcon = appearance === 'light' ? 'sunny-outline' : appearance === 'dark' ? 'moon-outline' : 'contrast-outline';
    return <Stack.Screen options={{
      headerRight: () => <View style={styles.webRow}>
            {showAppearance && <Pressable onPress={cycleAppearance} accessibilityLabel="Switch appearance" style={[styles.webBtn, {
          backgroundColor: colors.fill
        }]}>
                <Ionicons name={webAppearanceIcon} size={19} color={colors.ink} />
              </Pressable>}
            <Pressable onPress={openCart} accessibilityLabel={`Reservation cart, ${cartCount} items`} style={[styles.webBtn, {
          backgroundColor: colors.fill
        }]}>
              <Ionicons name="cart-outline" size={20} color={colors.ink} />
              {cartCount > 0 && <View style={[styles.webBadge, {
            backgroundColor: colors.accent
          }]}>
                  <Text style={[styles.webBadgeText, {
              color: colors.onAccent
            }]}>{cartCount > 99 ? '99+' : cartCount}</Text>
                </View>}
            </Pressable>
          </View>
    }} />;
  }

  const appearanceSf = appearance === 'light' ? 'sun.max' : appearance === 'dark' ? 'moon' : 'circle.lefthalf.filled';
  const appearanceMd = appearance === 'light' ? LightModeIcon : appearance === 'dark' ? DarkModeIcon : ContrastIcon;

  return <Stack.Toolbar placement="right" tintColor={colors.ink}>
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
      <Stack.Toolbar.Button icon={process.env.EXPO_OS === 'ios' ? 'cart' : ShoppingCartIcon} onPress={openCart} accessibilityLabel={`Reservation cart, ${cartCount} items`}>
        {cartCount > 0 ? <Stack.Toolbar.Badge style={{
        backgroundColor: colors.accent,
        color: colors.onAccent
      }}>{cartCount > 99 ? '99+' : String(cartCount)}</Stack.Toolbar.Badge> : null}
      </Stack.Toolbar.Button>
    </Stack.Toolbar>;
}

const styles = StyleSheet.create({
  webRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginRight: 8
  },
  webBtn: {
    width: 36,
    height: 36,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  webBadge: {
    position: 'absolute',
    top: -2,
    right: -2,
    minWidth: 17,
    height: 17,
    borderRadius: Radii.pill,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center'
  },
  webBadgeText: {
    fontSize: 10,
    fontWeight: '700'
  }
});
