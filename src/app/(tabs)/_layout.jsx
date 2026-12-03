import React from 'react';
import { DynamicColorIOS, Platform } from 'react-native';
import { NativeTabs } from 'expo-router/native-tabs';
import { MiniCartAccessory } from '@/components/MiniCartAccessory';
import { ShopColors } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { useReservationCart } from '@/store/cartStore';
import { isReservationHeld, useReservationsStore } from '@/store/reservationsStore';

export default function TabsLayout() {
  const {
    colors
  } = useShopTheme();
  const draft = useReservationCart(s => s.draft);
  const reservations = useReservationsStore(s => s.records);
  const cartCount = draft?.items?.reduce((total, item) => total + Number(item.quantity || 0), 0) || 0;
  const activeReservationsCount = reservations.filter(isReservationHeld).length;

  const tintColor = Platform.OS === 'ios' ? DynamicColorIOS({
    light: ShopColors.light.accent,
    dark: ShopColors.dark.accent
  }) : colors.accent;

  const contentStyle = {
    backgroundColor: colors.background
  };

  return <NativeTabs minimizeBehavior="onScrollDown" disableTransparentOnScrollEdge tintColor={tintColor} badgeBackgroundColor={colors.accent} backgroundColor={Platform.OS === 'ios' ? undefined : colors.tabBarBg} indicatorColor={Platform.OS === 'android' ? colors.accentSoft : undefined} iconColor={Platform.OS === 'ios' ? undefined : {
    default: colors.muted,
    selected: colors.accent
  }}>
      {cartCount > 0 ? <NativeTabs.BottomAccessory>
          <MiniCartAccessory />
        </NativeTabs.BottomAccessory> : null}

      <NativeTabs.Trigger name="(home)" contentStyle={contentStyle}>
        <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{
        default: 'house',
        selected: 'house.fill'
      }} md="home" />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="products" contentStyle={contentStyle}>
        <NativeTabs.Trigger.Label>Products</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{
        default: 'square.grid.2x2',
        selected: 'square.grid.2x2.fill'
      }} md="grid_view" />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="(scan)" contentStyle={contentStyle}>
        <NativeTabs.Trigger.Label>ScanSpace</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf="viewfinder" md="view_in_ar" />
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="reservations" contentStyle={contentStyle}>
        <NativeTabs.Trigger.Label>Pickups</NativeTabs.Trigger.Label>
        <NativeTabs.Trigger.Icon sf={{
        default: 'bag',
        selected: 'bag.fill'
      }} md="shopping_bag" />
        {activeReservationsCount > 0 ? <NativeTabs.Trigger.Badge>{String(activeReservationsCount)}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
    </NativeTabs>;
}
