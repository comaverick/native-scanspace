import React from 'react';
import { DynamicColorIOS, Platform } from 'react-native';
import { Tabs } from 'expo-router';
import { NativeTabs } from 'expo-router/native-tabs';
import { House, LayoutGrid, Scan, ShoppingBag } from 'lucide-react-native';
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

  if (Platform.OS === 'web') {
    return <Tabs screenOptions={{
      headerShown: false,
      sceneStyle: {
        backgroundColor: colors.background
      },
      tabBarActiveTintColor: colors.link,
      tabBarInactiveTintColor: colors.muted,
      tabBarStyle: {
        // A glass capsule over the page, as iOS 26 draws it on the phone
        position: 'absolute',
        left: 12,
        right: 12,
        bottom: 12,
        maxWidth: 440,
        marginHorizontal: 'auto',
        height: 64,
        paddingTop: 4,
        paddingBottom: 4,
        borderRadius: 32,
        borderTopWidth: 0,
        backgroundColor: colors.tabBarBg,
        backdropFilter: 'blur(20px) saturate(1.8)',
        WebkitBackdropFilter: 'blur(20px) saturate(1.8)',
        boxShadow: `inset 0 0 0 1px ${colors.glassBorder}, 0 8px 32px rgba(0, 0, 0, 0.12)`
      },
      tabBarLabelPosition: 'below-icon',
      tabBarIconStyle: {
        height: 22,
        marginTop: 2
      },
      tabBarLabelStyle: {
        fontFamily: 'Inter_500Medium',
        fontSize: 11,
        lineHeight: 14,
        fontWeight: '500',
        letterSpacing: 0,
        marginBottom: 4
      }
    }}>
        <Tabs.Screen name="(home)" options={{
        title: 'Home',
        tabBarIcon: ({
          color,
          focused
        }) => <House size={20} color={color} strokeWidth={focused ? 1.9 : 1.5} />
      }} />
        <Tabs.Screen name="products" options={{
        title: 'Products',
        tabBarIcon: ({
          color,
          focused
        }) => <LayoutGrid size={20} color={color} strokeWidth={focused ? 1.9 : 1.5} />
      }} />
        <Tabs.Screen name="(scan)" options={{
        title: 'ScanSpace',
        tabBarIcon: ({
          color,
          focused
        }) => <Scan size={20} color={color} strokeWidth={focused ? 1.9 : 1.5} />
      }} />
        <Tabs.Screen name="reservations" options={{
        title: 'Pickups',
        tabBarBadge: activeReservationsCount > 0 ? activeReservationsCount : undefined,
        tabBarBadgeStyle: {
          backgroundColor: colors.accent,
          color: colors.onAccent,
          fontSize: 10,
          fontWeight: '600'
        },
        tabBarIcon: ({
          color,
          focused
        }) => <ShoppingBag size={20} color={color} strokeWidth={focused ? 1.9 : 1.5} />
      }} />
      </Tabs>;
  }

  const tintColor = Platform.OS === 'ios' ? DynamicColorIOS({
    light: ShopColors.light.link,
    dark: ShopColors.dark.link
  }) : colors.link;

  const contentStyle = {
    backgroundColor: colors.background
  };

  return <NativeTabs minimizeBehavior="onScrollDown" disableTransparentOnScrollEdge tintColor={tintColor} badgeBackgroundColor={colors.accent} backgroundColor={Platform.OS === 'ios' ? undefined : colors.tabBarBg} indicatorColor={Platform.OS === 'android' ? colors.accentSoft : undefined} iconColor={Platform.OS === 'ios' ? undefined : {
    default: colors.muted,
    selected: colors.link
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
