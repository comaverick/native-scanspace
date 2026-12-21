import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GlassSurface } from '@/components/ui/GlassSurface';
import { listLaptopRooms, openLaptopRoom } from '@/features/scanspace/core/laptopRooms';
import { useScanSpaceStore } from '@/features/scanspace/store';
import { useShopTheme } from '@/hooks/use-shop-theme';
import RoomEditorScreen from './scanspace/editor';

/**
 * The phone's room screen alone, for the laptop browser (web dev server with SCAN_WEB_ROOMS, see metro.config.js):
 * /viewer?room=latest opens straight into that room, with a small switch between the laptop rooms. It is the app's own
 * editor screen, so a change made to it shows here too.
 */
export default function RoomViewerScreen() {
  const { room: asked } = useLocalSearchParams();
  const { width: winW, height: winH } = useWindowDimensions();
  // sideways: at the left under the view buttons, clear of the design panel
  const landscape = winW > winH;
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useShopTheme();
  const openRoom = useScanSpaceStore(s => s.openRoom);
  const [rooms, setRooms] = useState([]);
  const [shown, setShown] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    void listLaptopRooms().then(list => {
      if (active) setRooms(list);
    });
    return () => {
      active = false;
    };
  }, []);

  const key = (typeof asked === 'string' && rooms.some(r => r.key === asked) ? asked : rooms[0]?.key) || '';
  useEffect(() => {
    if (!key) return undefined;
    let active = true;
    const entry = rooms.find(r => r.key === key);
    openLaptopRoom(key, entry?.name).then(room => {
      if (!active) return;
      openRoom(room, null);
      setShown(key);
      setError('');
    }).catch(err => {
      if (active) setError(err instanceof Error ? err.message : 'This room could not be opened.');
    });
    return () => {
      active = false;
    };
  }, [key, rooms, openRoom]);

  if (Platform.OS !== 'web') return null;
  if (!shown || shown !== key) {
    return <View style={[styles.wait, { backgroundColor: colors.background }]}>
        <Text style={{ color: error ? colors.danger : colors.muted }}>
          {error || (rooms.length ? 'Opening the room…' : 'No laptop rooms: start the web server with SCAN_WEB_ROOMS set.')}
        </Text>
      </View>;
  }
  return <View style={styles.fill}>
      <RoomEditorScreen key={shown} />
      {rooms.length > 1 && <View pointerEvents="box-none" style={[styles.switchRow, { top: insets.top + 190 }, landscape && { top: insets.top + 104, left: 12 + insets.left, alignItems: 'flex-start' }]}>
          <GlassSurface tintColor={isDark ? 'rgba(18, 20, 26, 0.58)' : 'rgba(246, 246, 248, 0.76)'} style={styles.switch}>
            {rooms.map(r => <Pressable key={r.key} onPress={() => router.setParams({ room: r.key })} style={[styles.option, r.key === key && { backgroundColor: colors.accent }]}>
                <Text style={[styles.optionText, { color: r.key === key ? colors.onAccent : colors.ink }]}>{r.name}</Text>
              </Pressable>)}
          </GlassSurface>
        </View>}
    </View>;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  wait: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  switchRow: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  switch: { flexDirection: 'row', borderRadius: 999, padding: 4, gap: 4, overflow: 'hidden' },
  option: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 999 },
  optionText: { fontSize: 13, fontWeight: '600' }
});
