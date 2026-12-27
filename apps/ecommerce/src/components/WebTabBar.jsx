import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { House, LayoutGrid, Package, Scan } from 'lucide-react-native';
import { Type } from '@/constants/theme';
import { usePickupCount } from '@/hooks/use-counts';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';

const TABS = { '(home)': ['Shop', House], products: ['Products', LayoutGrid], '(scan)': ['ScanSpace', Scan], reservations: ['Pickups', Package] };

/** The tab bar in a phone's browser: a glass capsule over the page, as iOS 26 draws it in the app. A wide window has the menu at the top. */
export function WebTabBar({ state, navigation }) {
  const { colors } = useShopTheme();
  const { desktop } = usePage();
  const pickups = usePickupCount();
  if (desktop) return null;
  return <View accessibilityRole="tablist" style={[styles.bar, { backgroundColor: colors.bar, boxShadow: `inset 0 0 0 1px ${colors.glassBorder}, 0 8px 28px rgba(0, 0, 0, 0.14)` }]}>
      {state.routes.filter(route => TABS[route.name]).map(route => {
        const [name, Glyph] = TABS[route.name];
        const here = state.routes[state.index].key === route.key;
        const color = here ? colors.ink : colors.muted;
        return <Pressable
            key={route.key}
            accessibilityRole="tab"
            accessibilityState={{ selected: here }}
            onPress={() => {
              const press = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
              if (!here && !press.defaultPrevented) navigation.navigate(route.name);
            }}
            style={styles.tab}
          >
            <Glyph size={20} color={color} strokeWidth={here ? 1.9 : 1.6} />
            <Text style={[Type.caption, Type.medium, { color }]}>{name}</Text>
            <View style={[styles.mark, here && { backgroundColor: colors.tool }]} />
            {route.name === 'reservations' && pickups > 0 ? <View style={[styles.badge, { backgroundColor: colors.tool }]}><Text style={[Type.caption2, styles.count, { color: colors.onTool }]}>{pickups}</Text></View> : null}
          </Pressable>;
      })}
    </View>;
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', left: 12, right: 12, bottom: 12, maxWidth: 440, marginHorizontal: 'auto', height: 64, borderRadius: 32, flexDirection: 'row', backdropFilter: 'blur(20px) saturate(1.8)', WebkitBackdropFilter: 'blur(20px) saturate(1.8)' },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2 },
  mark: { width: 16, height: 3, borderRadius: 2 },
  badge: { position: 'absolute', top: 6, left: '50%', marginLeft: 6, minWidth: 16, height: 16, borderRadius: 8, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  count: { fontSize: 10, lineHeight: 13 }
});
