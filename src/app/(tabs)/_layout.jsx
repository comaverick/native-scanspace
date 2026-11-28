import React from 'react';
import { Tabs } from 'expo-router';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { useReservationCart } from '@/store/cartStore';
import { isReservationHeld, useReservationsStore } from '@/store/reservationsStore';

export default function TabsLayout() {
  const {
    colors
  } = useShopTheme();
  const draft = useReservationCart(s => s.draft);
  const showCart = useReservationCart(s => s.show);
  const reservations = useReservationsStore(s => s.records);
  const cartCount = draft?.items?.reduce((total, item) => total + Number(item.quantity || 0), 0) || 0;
  const activeReservationsCount = reservations.filter(isReservationHeld).length;
  return <Tabs screenOptions={{
    headerShown: false,
    tabBarActiveTintColor: colors.accent,
    tabBarInactiveTintColor: colors.muted,
    tabBarStyle: {
      backgroundColor: colors.tabBarBg,
      borderTopColor: colors.line,
      borderTopWidth: 1
    },
    tabBarLabelStyle: {
      fontSize: 11,
      fontWeight: '600'
    }
  }}>
      <Tabs.Screen name="index" options={{
      title: 'Home',
      tabBarIcon: ({
        color,
        size,
        focused
      }) => <Ionicons name={focused ? 'home' : 'home-outline'} size={size} color={typeof color === 'string' ? color : colors.muted} />
    }} />

      <Tabs.Screen name="products" options={{
      title: 'Products',
      tabBarIcon: ({
        color,
        size,
        focused
      }) => <Ionicons name={focused ? 'grid' : 'grid-outline'} size={size} color={typeof color === 'string' ? color : colors.muted} />
    }} />

      <Tabs.Screen name="cart-trigger" listeners={{
      tabPress: e => {
        e.preventDefault();
        showCart();
      }
    }} options={{
      title: 'Cart',
      tabBarBadge: cartCount > 0 ? cartCount : undefined,
      tabBarBadgeStyle: {
        backgroundColor: colors.accent,
        color: colors.onAccent,
        fontSize: 10,
        fontWeight: '700'
      },
      tabBarIcon: ({
        color,
        size
      }) => <Ionicons name="cart-outline" size={size} color={typeof color === 'string' ? color : colors.muted} />
    }} />

      <Tabs.Screen name="scanspace" options={{
      title: 'ScanSpace',
      tabBarIcon: ({
        color,
        size
      }) => <MaterialCommunityIcons name="cube-scan" size={size} color={typeof color === 'string' ? color : colors.muted} />
    }} />

      <Tabs.Screen name="reservations" options={{
      title: 'Pickups',
      tabBarBadge: activeReservationsCount > 0 ? activeReservationsCount : undefined,
      tabBarBadgeStyle: {
        backgroundColor: colors.success,
        color: '#ffffff',
        fontSize: 10,
        fontWeight: '700'
      },
      tabBarIcon: ({
        color,
        size,
        focused
      }) => <Ionicons name={focused ? 'receipt' : 'receipt-outline'} size={size} color={typeof color === 'string' ? color : colors.muted} />
    }} />
    </Tabs>;
}
