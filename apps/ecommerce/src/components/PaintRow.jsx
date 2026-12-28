import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, withTiming } from 'react-native-reanimated';
import { EASE_OUT } from '@/components/ui/Moves';
import { Motion } from '@/constants/theme';
import { paintName } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';

/** The shop's paints side by side. A ring goes round the chosen one. */
export function PaintRow({ paints, chosenColor, onChoose, style }) {
  const { colors } = useShopTheme();
  return <View style={[styles.row, style]} accessibilityRole="radiogroup" accessibilityLabel="Paint colour">
      {paints.map(paint => {
        const chosen = paint.scanSpace.color.toLowerCase() === chosenColor?.toLowerCase();
        return <Pressable
            key={paint._id}
            onPress={() => {
              if (chosen) return;
              haptics.select();
              onChoose(paint);
            }}
            hitSlop={{ top: 4, bottom: 4 }}
            accessibilityRole="radio"
            accessibilityState={{ checked: chosen }}
            accessibilityLabel={paintName(paint)}
            style={styles.paint}
          >
            <View style={[styles.color, { backgroundColor: paint.scanSpace.color, borderColor: colors.line }]} />
            <Ring on={chosen} color={colors.tool} />
          </Pressable>;
      })}
    </View>;
}

function Ring({ on, color }) {
  const move = useAnimatedStyle(() => ({ opacity: withTiming(on ? 1 : 0, { duration: Motion.fast }), transform: [{ scale: withTiming(on ? 1 : 0.8, { duration: Motion.normal, easing: EASE_OUT }) }] }));
  return <Animated.View pointerEvents="none" style={[styles.ring, { borderColor: color }, move]} />;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', gap: 10 },
  paint: { flex: 1, maxWidth: 56, aspectRatio: 1, minHeight: 36 },
  color: { flex: 1, borderRadius: 12, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth },
  ring: { position: 'absolute', left: -4, right: -4, top: -4, bottom: -4, borderRadius: 16, borderCurve: 'continuous', borderWidth: 2 }
});
