import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { Radii } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';

const TOOTH = 14;
const TEAR = 8;

/** A paper receipt: its lower edge is torn off. */
export function Paper({ children, style, padding = 16 }) {
  const { colors } = useShopTheme();
  const [width, setWidth] = useState(0);
  const teeth = Math.max(1, Math.round(width / TOOTH));
  const step = width / teeth;
  const edge = Array.from({ length: teeth }, (_, i) => `L${(i + 0.5) * step} ${TEAR} L${(i + 1) * step} 0`).join(' ');
  return <View style={style} onLayout={event => setWidth(event.nativeEvent.layout.width)}>
      <View style={[styles.sheet, { backgroundColor: colors.surface, padding }]}>{children}</View>
      {width > 0 ? <Svg width={width} height={TEAR} style={styles.edge}>
          <Path d={`M0 0 ${edge} Z`} fill={colors.surface} />
        </Svg> : <View style={styles.space} />}
    </View>;
}

/** The dashed line between two parts of a receipt. */
export function PaperLine({ style }) {
  const { colors } = useShopTheme();
  // The iPhone draws dashes only on a line that goes all the way round.
  return <View style={[styles.line, style]}><View style={[styles.dashes, { borderColor: colors.line }]} /></View>;
}

const styles = StyleSheet.create({
  sheet: { borderTopLeftRadius: Radii.cardSm, borderTopRightRadius: Radii.cardSm, borderCurve: 'continuous' },
  edge: { marginTop: -0.5 },
  space: { height: TEAR },
  line: { height: 1, overflow: 'hidden' },
  dashes: { height: 3, borderWidth: 1, borderStyle: 'dashed' }
});
