import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Radii, Spacing } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { useStoreAppearance } from '@/store/appearanceStore';
import { useReservationCart } from '@/store/cartStore';
import { AppearanceModal } from './AppearanceModal';
import { BrandLogo } from './BrandLogo';

export function AppHeader({
  title,
  showBrand = true,
  rightExtra
}) {
  const insets = useSafeAreaInsets();
  const {
    colors
  } = useShopTheme();
  const appearance = useStoreAppearance(s => s.appearance);
  const draft = useReservationCart(s => s.draft);
  const showCart = useReservationCart(s => s.show);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const cartCount = draft?.items?.reduce((total, item) => total + Number(item.quantity || 0), 0) || 0;
  const appearanceIcon = appearance === 'light' ? 'sunny-outline' : appearance === 'dark' ? 'moon-outline' : 'contrast-outline';
  return <View style={[styles.wrapper, {
    paddingTop: Math.max(insets.top, 8),
    backgroundColor: colors.glass,
    borderBottomColor: colors.line
  }]}>
      <View style={styles.row}>
        {showBrand ? <BrandLogo width={142} /> : <Text style={[styles.title, {
        color: colors.ink
      }]} numberOfLines={1}>
            {title}
          </Text>}

        <View style={styles.actions}>
          {rightExtra}
          <Pressable onPress={() => setAppearanceOpen(true)} accessibilityLabel="Appearance settings" style={({
          pressed
        }) => [styles.iconBtn, pressed && {
          backgroundColor: colors.surface
        }]}>
            <Ionicons name={appearanceIcon} size={22} color={colors.ink} />
          </Pressable>

          <Pressable onPress={showCart} accessibilityLabel={`Reservation cart, ${cartCount} items`} style={({
          pressed
        }) => [styles.iconBtn, pressed && {
          backgroundColor: colors.surface
        }]}>
            <Ionicons name="cart-outline" size={23} color={colors.ink} />
            {cartCount > 0 && <View style={[styles.badge, {
            backgroundColor: colors.accent
          }]}>
                <Text style={[styles.badgeText, {
              color: colors.onAccent
            }]}>
                  {cartCount > 99 ? '99+' : cartCount}
                </Text>
              </View>}
          </Pressable>
        </View>
      </View>

      <AppearanceModal visible={appearanceOpen} onClose={() => setAppearanceOpen(false)} />
    </View>;
}

const styles = StyleSheet.create({
  wrapper: {
    borderBottomWidth: 1,
    paddingHorizontal: Spacing.lg,
    paddingBottom: 10
  },
  row: {
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.5
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4
  },
  iconBtn: {
    width: 42,
    height: 42,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative'
  },
  badge: {
    position: 'absolute',
    top: 3,
    right: 2,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700'
  }
});
