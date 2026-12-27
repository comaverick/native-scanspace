import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { splitName } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';

/** The shop's paint colours as dots; the chosen one has an orange ring. */
export function PaintDots({ paints, chosenColor, onChoose, style }) {
  const { colors } = useShopTheme();
  return <View style={[styles.row, style]}>
      {paints.map(paint => {
        const color = paint.scanSpace.color;
        const chosen = color.toLowerCase() === chosenColor?.toLowerCase();
        return <Pressable
            key={paint._id}
            onPress={() => {
              if (chosen) return;
              haptics.select();
              onChoose(paint);
            }}
            accessibilityRole="radio"
            accessibilityState={{ checked: chosen }}
            accessibilityLabel={splitName(paint.name).title}
            style={[styles.ring, { borderColor: chosen ? colors.tool : 'transparent' }]}
          >
            <View style={[styles.dot, { backgroundColor: color, borderColor: colors.line }]} />
          </Pressable>;
      })}
    </View>;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', marginLeft: -4 },
  ring: { width: 42, height: 42, borderRadius: 21, borderWidth: 2, padding: 2 },
  dot: { flex: 1, borderRadius: 18, borderWidth: 1 }
});
