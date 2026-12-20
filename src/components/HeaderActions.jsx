import React from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { Stack } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import BrightnessAutoIcon from '@expo/material-symbols/brightness_auto.xml';
import ContrastIcon from '@expo/material-symbols/contrast.xml';
import DarkModeIcon from '@expo/material-symbols/dark_mode.xml';
import LightModeIcon from '@expo/material-symbols/light_mode.xml';
import ShoppingCartIcon from '@expo/material-symbols/shopping_cart.xml';
import { Fonts, Radii, Type } from '@/constants/theme';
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
  webLeft,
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
      ...(webLeft ? {
        title: 'Multirays',
        headerTitle: () => null,
        headerLeft: () => <View style={styles.webLeftWrap}>{webLeft}</View>
      } : {}),
      headerRight: () => <View style={styles.webRow}>
            {showSearch && onSearchPress ? <Pressable onPress={onSearchPress} accessibilityRole="search" accessibilityLabel="Search catalog" style={({
          pressed
        }) => [styles.webIconBtn, pressed && {
          opacity: 0.55
        }]}>
                <Ionicons name="search-outline" size={20} color={colors.muted} />
              </Pressable> : null}
            {showAppearance && <Pressable onPress={cycleAppearance} accessibilityLabel="Switch appearance" style={({
          pressed
        }) => [styles.webIconBtn, pressed && {
          opacity: 0.55
        }]}>
                <Ionicons name={webAppearanceIcon} size={20} color={colors.muted} />
              </Pressable>}
            <Pressable onPress={openCart} accessibilityLabel={`Reservation cart, ${cartCount} items`} style={({
          pressed
        }) => [styles.webBagBtn, pressed && {
          opacity: 0.6
        }]}>
              <Ionicons name="bag-outline" size={20} color={colors.ink} />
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
      <Stack.Toolbar.Button icon={process.env.EXPO_OS === 'ios' ? 'bag' : ShoppingCartIcon} onPress={openCart} accessibilityLabel={`Reservation cart, ${cartCount} items`}>
        {cartCount > 0 ? <Stack.Toolbar.Badge style={{
        backgroundColor: colors.accent,
        color: colors.onAccent
      }}>{cartCount > 99 ? '99+' : String(cartCount)}</Stack.Toolbar.Badge> : null}
      </Stack.Toolbar.Button>
    </Stack.Toolbar>;
}

const styles = StyleSheet.create({
  webLeftWrap: {
    marginLeft: 20,
    justifyContent: 'center'
  },
  webRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginRight: 12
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
