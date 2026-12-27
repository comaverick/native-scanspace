import React from 'react';
import { DynamicColorIOS, Platform } from 'react-native';
import { Tabs } from 'expo-router';
import { NativeTabs } from 'expo-router/native-tabs';
import { MiniCartAccessory } from '@/components/MiniCartAccessory';
import { WebTabBar } from '@/components/WebTabBar';
import { Fonts, ShopColors } from '@/constants/theme';
import { useCartCount, usePickupCount } from '@/hooks/use-counts';
import { useShopTheme } from '@/hooks/use-shop-theme';

export default function TabsLayout() {
  const {
    colors
  } = useShopTheme();
  const cartCount = useCartCount();
  const pickups = usePickupCount();

  if (Platform.OS === 'web') {
    return <Tabs tabBar={props => <WebTabBar {...props} />} screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.background } }}>
        <Tabs.Screen name="(home)" options={{ title: 'Shop' }} />
        <Tabs.Screen name="products" options={{ title: 'Products' }} />
        <Tabs.Screen name="(scan)" options={{ title: 'ScanSpace' }} />
        <Tabs.Screen name="reservations" options={{ title: 'Pickups' }} />
      </Tabs>;
  }

  const tintColor = Platform.OS === 'ios' ? DynamicColorIOS({
    light: ShopColors.light.accent,
    dark: ShopColors.dark.link
  }) : colors.link;

  const contentStyle = {
    backgroundColor: colors.background
  };

  return <NativeTabs minimizeBehavior="onScrollDown" disableTransparentOnScrollEdge tintColor={tintColor} badgeBackgroundColor={Platform.OS === 'ios' ? colors.toolDeep : colors.tool} badgeTextColor={colors.onTool} labelStyle={{ fontFamily: Fonts.sans, fontWeight: '500' }} backgroundColor={Platform.OS === 'ios' ? undefined : colors.surface} indicatorColor={Platform.OS === 'android' ? colors.accentSoft : undefined} iconColor={Platform.OS === 'ios' ? undefined : {
    default: colors.muted,
    selected: colors.link
  }}>
      {cartCount > 0 ? <NativeTabs.BottomAccessory>
          <MiniCartAccessory />
        </NativeTabs.BottomAccessory> : null}

      <NativeTabs.Trigger name="(home)" contentStyle={contentStyle}>
        <NativeTabs.Trigger.Label>Shop</NativeTabs.Trigger.Label>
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
        default: 'shippingbox',
        selected: 'shippingbox.fill'
      }} md="package_2" />
        {pickups > 0 ? <NativeTabs.Trigger.Badge>{String(pickups)}</NativeTabs.Trigger.Badge> : null}
      </NativeTabs.Trigger>
    </NativeTabs>;
}
