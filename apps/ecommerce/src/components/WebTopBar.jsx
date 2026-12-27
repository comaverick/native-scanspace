import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router, usePathname } from 'expo-router';
import { ChevronLeft, Contrast, Moon, ShoppingBag, Sun } from 'lucide-react-native';
import { BrandLogo } from '@/components/BrandLogo';
import { Radii, Type } from '@/constants/theme';
import { useCartCount, usePickupCount } from '@/hooks/use-counts';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { useStoreAppearance } from '@/store/appearanceStore';
import { useReservationCart } from '@/store/cartStore';

const NEXT = { system: 'light', light: 'dark', dark: 'system' };
const MENU = [
  ['/', 'Shop', path => path === '/'],
  ['/products', 'Products', path => path.startsWith('/product')],
  ['/scanspace', 'ScanSpace', path => path.startsWith('/scanspace')],
  ['/reservations', 'Pickups', path => path.startsWith('/reservations')]
];

/**
 * The top of a page in a browser. A wide window gets the logo, the menu and the bag; a phone gets the page's title, or a
 * way back. `over` lays it on the picture below, and `scrolled` puts glass behind it once the page has moved.
 */
export function WebTopBar({ title, left, back = false, over = false, scrolled = false }) {
  const { colors } = useShopTheme();
  const { gutter, desktop } = usePage();
  const path = usePathname();
  const pickups = usePickupCount();
  const count = useCartCount();
  const showCart = useReservationCart(s => s.show);
  const appearance = useStoreAppearance(s => s.appearance);
  const setAppearance = useStoreAppearance(s => s.setAppearance);
  const Look = appearance === 'light' ? Sun : appearance === 'dark' ? Moon : Contrast;

  const glass = { backgroundColor: colors.bar, backdropFilter: 'blur(20px) saturate(1.6)', WebkitBackdropFilter: 'blur(20px) saturate(1.6)' };
  const ground = desktop || !over ? { backgroundColor: colors.background } : scrolled && !back ? glass : null;
  const round = back && !desktop ? glass : null;

  return <View style={[styles.bar, { paddingLeft: desktop ? gutter : 16, paddingRight: (desktop ? gutter : 16) - (round ? 0 : 10) }, ground]}>
      {desktop ? <>
          <Pressable onPress={() => router.navigate('/')} accessibilityRole="link" accessibilityLabel="Multirays, to the shop"><BrandLogo width={124} /></Pressable>
          <View style={styles.menu} accessibilityRole="menubar">
            {MENU.map(([href, name, isHere]) => {
              const here = isHere(path);
              return <Pressable key={href} onPress={() => router.navigate(href)} accessibilityRole="link" accessibilityState={{ selected: here }} style={({ hovered }) => [styles.link, hovered && !here && { backgroundColor: colors.fill }]}>
                  <Text style={[Type.subhead, Type.medium, { color: here ? colors.ink : colors.muted }]}>{name}{href === '/reservations' && pickups > 0 ? ` (${pickups})` : ''}</Text>
                  <View style={[styles.mark, here && { backgroundColor: colors.tool }]} />
                </Pressable>;
            })}
          </View>
        </> : back ? <Pressable onPress={() => router.canGoBack() ? router.back() : router.replace('/products')} accessibilityRole="button" accessibilityLabel="Back" style={[styles.icon, round]}>
            <ChevronLeft size={22} color={colors.ink} strokeWidth={1.8} />
          </Pressable> : left || <Text accessibilityRole="header" style={[Type.largeTitle, styles.title, { color: colors.ink }]}>{title}</Text>}

      <View style={styles.gap} />

      {back && !desktop ? null : <Pressable onPress={() => setAppearance(NEXT[appearance])} accessibilityRole="button" accessibilityLabel={`Appearance: ${appearance}. Change`} style={styles.icon}>
          <Look size={20} color={colors.ink} strokeWidth={1.6} />
        </Pressable>}
      <Pressable onPress={showCart} accessibilityRole="button" accessibilityLabel={`Your bag, ${count} ${count === 1 ? 'item' : 'items'}`} style={[styles.icon, round]}>
        <ShoppingBag size={20} color={colors.ink} strokeWidth={1.6} />
        {count > 0 ? <View style={[styles.badge, { backgroundColor: colors.tool }]}>
            <Text style={[Type.caption2, styles.count, { color: colors.onTool }]}>{count > 99 ? '99+' : count}</Text>
          </View> : null}
      </Pressable>
    </View>;
}

const styles = StyleSheet.create({
  bar: { height: 64, flexDirection: 'row', alignItems: 'center' },
  title: { fontSize: 30, lineHeight: 44 },
  menu: { flexDirection: 'row', gap: 4, marginLeft: 32 },
  link: { height: 40, paddingHorizontal: 12, justifyContent: 'center', borderRadius: Radii.pill },
  mark: { position: 'absolute', bottom: 2, left: 12, width: 16, height: 3, borderRadius: 2 },
  gap: { flex: 1 },
  icon: { width: 44, height: 44, borderRadius: Radii.pill, alignItems: 'center', justifyContent: 'center' },
  badge: { position: 'absolute', top: 2, right: 0, minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  count: { fontSize: 11, lineHeight: 14 }
});
