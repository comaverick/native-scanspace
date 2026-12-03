import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { NativeTabs } from 'expo-router/native-tabs';
import { Icon } from '@/components/ui/Icon';
import { Type } from '@/constants/theme';
import { formatPrice, getBranchById } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useReservationCart } from '@/store/cartStore';

/**
 * Minimal iOS 26 NativeTabs.BottomAccessory mini-cart bar.
 * Sits transparently inside UIKit's native Liquid Glass pill above the tab bar.
 */
export function MiniCartAccessory() {
  const placement = NativeTabs.BottomAccessory.usePlacement();
  const {
    colors
  } = useShopTheme();
  const draft = useReservationCart(s => s.draft);
  const branchId = useReservationCart(s => s.branchId);
  const showCart = useReservationCart(s => s.show);

  const count = draft?.items?.reduce((sum, item) => sum + Number(item.quantity || 0), 0) || 0;
  const total = draft?.total || 0;
  const branch = getBranchById(branchId);

  function handleOpen() {
    haptics.tap();
    showCart();
  }

  if (placement === 'inline') {
    return <Pressable onPress={handleOpen} accessibilityRole="button" accessibilityLabel={`Open reservation cart, ${count} items, ${formatPrice(total)}`} style={({
      pressed
    }) => [styles.inlineRow, pressed && {
      opacity: 0.65
    }]}>
        <Icon sf="bag.fill" ion="bag" size={14} color={colors.accent} />
        <Text style={[styles.inlineText, {
        color: colors.ink
      }]} numberOfLines={1}>
          {count} · {formatPrice(total)}
        </Text>
      </Pressable>;
  }

  return <Pressable onPress={handleOpen} accessibilityRole="button" accessibilityLabel={`Open reservation cart, ${count} items, ${formatPrice(total)}`} style={({
    pressed
  }) => [styles.regularRow, pressed && {
    opacity: 0.65
  }]}>
      <Icon sf="bag.fill" ion="bag" size={18} color={colors.accent} />

      <View style={styles.copy}>
        <Text style={[styles.title, {
        color: colors.ink
      }]} numberOfLines={1}>
          {count} {count === 1 ? 'item' : 'items'} · {formatPrice(total)}
        </Text>
        <Text style={[styles.subtitle, {
        color: colors.muted
      }]} numberOfLines={1}>
          {branch ? branch.name : 'Tap to review cart'}
        </Text>
      </View>

      <View style={styles.action}>
        <Text style={[styles.actionText, {
        color: colors.accent
      }]}>Review</Text>
        <Icon sf="chevron.right" ion="chevron-forward" size={12} weight="semibold" color={colors.accent} />
      </View>
    </Pressable>;
}

const styles = StyleSheet.create({
  regularRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 12
  },
  copy: {
    flex: 1,
    gap: 1
  },
  title: {
    ...Type.subhead,
    fontWeight: '600'
  },
  subtitle: {
    ...Type.caption
  },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3
  },
  actionText: {
    ...Type.subhead,
    fontWeight: '600'
  },
  inlineRow: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10,
    gap: 6
  },
  inlineText: {
    ...Type.footnote,
    fontWeight: '600'
  }
});
