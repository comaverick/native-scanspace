import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { GlassSurface } from '@/components/ui/GlassSurface';
import { Radii } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { floorFinishes, paintColors } from '../core/finishCatalog';

const isDark = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b < 140;
};

/** One wall, all walls or the floor. `target`: 'wall', 'walls', 'floor' or '' (a wall is still to be tapped). */
export function SurfaceTargets({ target, onTarget, style }) {
  const { colors } = useShopTheme();
  return <View style={[styles.targets, { backgroundColor: colors.accentSoft }, style]}>
      {[['wall', target === 'wall' ? 'This wall' : 'One wall'], ['walls', 'All walls'], ['floor', 'Floor']].map(([id, label]) => {
      const active = target === id || (!target && id === 'wall');
      return <Pressable key={id} hitSlop={4} accessibilityRole="button" accessibilityState={{ selected: active }} accessibilityLabel={label} onPress={() => onTarget(id)} style={[styles.target, active && {
        backgroundColor: colors.accent
      }]}>
            <Text numberOfLines={1} style={[styles.targetText, { color: active ? colors.onAccent : colors.ink }]}>{label}</Text>
          </Pressable>;
    })}
    </View>;
}

/** A floor drawn small: its boards or tiles in its colour. */
function FloorPicture({ finish }) {
  const line = isDark(finish.color) ? 'rgba(255,255,255,0.28)' : 'rgba(0,0,0,0.2)';
  if (finish.pattern === 'tile') {
    return <>
        <View style={[styles.lineAcross, { top: '50%', backgroundColor: line }]} />
        <View style={[styles.lineDown, { left: '50%', top: 0, bottom: 0, backgroundColor: line }]} />
      </>;
  }
  return <>
      {[25, 50, 75].map(top => <View key={top} style={[styles.lineAcross, { top: `${top}%`, backgroundColor: line }]} />)}
      {[[0, 60], [25, 30], [50, 75], [75, 40]].map(([top, left]) => <View key={top} style={[styles.lineDown, { left: `${left}%`, top: `${top}%`, height: '25%', backgroundColor: line }]} />)}
    </>;
}

/**
 * What to paint and with what, in a strip under the room: the room stays in sight while a colour is tried.
 * `material`: what the chosen surface has now (null: several differ); `changed`: it is not as it was scanned.
 * `note`: why the chosen wall takes no colour.
 */
export function PaintStrip({ target, note, material, changed, wide, tint, onTarget, onChoose, onOriginal, onTurn, onMore, onClose }) {
  const { colors } = useShopTheme();
  const floor = target === 'floor';
  const choices = floor ? floorFinishes : paintColors;
  const isChosen = choice => changed && material && material.color.toLowerCase() === choice.color.toLowerCase() && (!floor || material.kind === choice.kind.toLowerCase());
  const swatch = (key, label, name, chosen, onPress, look, inside) => <Pressable key={key} accessibilityRole="button" accessibilityLabel={name} accessibilityState={{ selected: Boolean(chosen) }} onPress={onPress} style={wide ? styles.choiceWide : styles.choice}>
      <View style={[styles.ring, { borderColor: chosen ? colors.accent : 'transparent' }, floor && styles.ringFloor]}>
        <View style={[styles.swatch, { borderColor: colors.line }, floor && styles.swatchFloor, look]}>{inside}</View>
      </View>
      {!wide && <Text numberOfLines={1} style={[styles.choiceText, { color: chosen ? colors.link : colors.ink }]}>{label}</Text>}
    </Pressable>;
  const actions = <View style={styles.actions}>
      {floor && <Pressable hitSlop={4} onPress={onTurn} accessibilityRole="button" accessibilityLabel="Turn the floor" style={styles.round}>
          <Ionicons name="sync-outline" size={18} color={colors.ink} />
        </Pressable>}
      <Pressable hitSlop={4} onPress={onMore} accessibilityRole="button" accessibilityLabel="Store products and finishes" style={styles.round}>
        <Ionicons name="pricetag-outline" size={18} color={colors.ink} />
      </Pressable>
      <Pressable hitSlop={4} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close the colours" style={styles.round}>
        <Ionicons name="close" size={20} color={colors.ink} />
      </Pressable>
    </View>;
  const list = target && !note ? <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" style={styles.list} contentContainerStyle={wide ? styles.listInWide : styles.listIn}>
      {swatch('original', 'As it was', 'As it was scanned', !changed, onOriginal, { backgroundColor: 'transparent', borderStyle: 'dashed', borderColor: colors.muted }, <Ionicons name="arrow-undo" size={15} color={colors.ink} />)}
      {choices.map(choice => swatch(choice.id, choice.name, choice.name, isChosen(choice), () => onChoose(choice), { backgroundColor: choice.color }, floor ? <FloorPicture finish={choice} /> : null))}
    </ScrollView> : <View style={[styles.list, styles.prompt, !wide && { height: 66 }]}>
      <Text style={[styles.promptText, { color: colors.ink }]}>{note || 'Tap a wall in the room to choose it'}</Text>
    </View>;
  if (wide) {
    return <GlassSurface interactive tintColor={tint} style={styles.stripWide}>
        <SurfaceTargets target={target} onTarget={onTarget} />
        {list}
        {actions}
      </GlassSurface>;
  }
  return <GlassSurface interactive tintColor={tint} style={styles.strip}>
      <View style={styles.row}>
        <SurfaceTargets target={target} onTarget={onTarget} style={{ flex: 1 }} />
        {actions}
      </View>
      {list}
    </GlassSurface>;
}

const styles = StyleSheet.create({
  strip: { borderRadius: 26, paddingTop: 8, paddingBottom: 6 },
  stripWide: { height: 52, borderRadius: 26, paddingLeft: 7, paddingRight: 4, flexDirection: 'row', alignItems: 'center', gap: 4 },
  row: { flexDirection: 'row', alignItems: 'center', paddingLeft: 8, paddingRight: 4, gap: 4 },
  targets: { flexDirection: 'row', borderRadius: Radii.pill, padding: 2 },
  target: { flexGrow: 1, height: 34, paddingHorizontal: 11, borderRadius: Radii.pill, alignItems: 'center', justifyContent: 'center' },
  targetText: { fontSize: 13, fontWeight: '600' },
  actions: { flexDirection: 'row', alignItems: 'center' },
  round: { width: 38, height: 40, alignItems: 'center', justifyContent: 'center' },
  list: { flex: 1, flexBasis: 'auto', minWidth: 0 },
  listIn: { paddingHorizontal: 8, paddingTop: 8 },
  listInWide: { paddingHorizontal: 4, alignItems: 'center' },
  choice: { width: 66, alignItems: 'center', gap: 2 },
  choiceWide: { width: 46, height: 46, alignItems: 'center', justifyContent: 'center' },
  choiceText: { fontSize: 11, fontWeight: '500', maxWidth: 64 },
  ring: { width: 42, height: 42, borderRadius: 21, borderWidth: 2.5, alignItems: 'center', justifyContent: 'center' },
  ringFloor: { borderRadius: 13 },
  swatch: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  swatchFloor: { borderRadius: 9 },
  lineAcross: { position: 'absolute', left: 0, right: 0, height: 1 },
  lineDown: { position: 'absolute', width: 1 },
  prompt: { justifyContent: 'center', alignItems: 'center', paddingHorizontal: 12 },
  promptText: { fontSize: 13.5, fontWeight: '500', textAlign: 'center' }
});
