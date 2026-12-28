import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { House, LayoutGrid, Package, Scan } from 'lucide-react-native';
import { Slide } from '@/components/ui/Moves';
import { Type } from '@/constants/theme';
import { usePickupCount } from '@/hooks/use-counts';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';

const TABS = { '(home)': ['Shop', House], products: ['Products', LayoutGrid], '(scan)': ['ScanSpace', Scan], reservations: ['Pickups', Package] };

/** The tab bar in a phone's browser: a capsule over the page, as iOS 26 has it in the app. A wide window has the menu at the top. */
export function WebTabBar({ state, navigation }) {
  const { colors, isDark } = useShopTheme();
  const { desktop } = usePage();
  const pickups = usePickupCount();
  const [width, setWidth] = useState(0);
  if (desktop) return null;
  const tabs = state.routes.filter(route => TABS[route.name]);
  const tab = (width - 12) / tabs.length;
  return <View accessibilityRole="tablist" onLayout={event => setWidth(event.nativeEvent.layout.width)} style={[styles.bar, { backgroundColor: colors.bar, boxShadow: `inset 0 0 0 1px ${colors.glassBorder}, 0 12px 32px rgba(0, 0, 0, ${isDark ? 0.5 : 0.14})` }]}>
      {width ? <Slide to={tabs.findIndex(route => route.key === state.routes[state.index].key) * tab} width={tab} style={[styles.mark, { backgroundColor: isDark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(27, 24, 21, 0.07)' }]} /> : null}
      {tabs.map(route => {
        const [name, Glyph] = TABS[route.name];
        const here = state.routes[state.index].key === route.key;
        const color = here ? colors.link : colors.muted;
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
            {route.name === 'reservations' && pickups > 0 ? <View style={[styles.badge, { backgroundColor: colors.tool }]}><Text style={[Type.caption2, styles.count, { color: colors.onTool }]}>{pickups}</Text></View> : null}
          </Pressable>;
      })}
    </View>;
}

const styles = StyleSheet.create({
  bar: { position: 'absolute', left: 12, right: 12, bottom: 12, maxWidth: 440, marginHorizontal: 'auto', height: 64, padding: 6, borderRadius: 32, flexDirection: 'row' },
  tab: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 2 },
  mark: { position: 'absolute', left: 6, top: 6, bottom: 6, borderRadius: 26 },
  badge: { position: 'absolute', top: 2, left: '50%', marginLeft: 6, minWidth: 16, height: 16, borderRadius: 8, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center' },
  count: { fontSize: 10, lineHeight: 13 }
});
