import React, { useId } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

const WAYS = { down: ['0', '0', '0', '1'], up: ['0', '1', '0', '0'], right: ['0', '0', '1', '0'] };

/** Lets a photo run out into the colour beside it: solid at the start, gone at the end. `hold` is how far it stays solid. */
export function Fade({ color, way = 'down', hold = 0, style }) {
  const id = `fade${useId().replace(/[^a-z0-9]/gi, '')}`;
  const [x1, y1, x2, y2] = WAYS[way];
  return <View pointerEvents="none" style={[styles.fade, style]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={id} x1={x1} y1={y1} x2={x2} y2={y2}>
            <Stop offset={hold} stopColor={color} stopOpacity={1} />
            <Stop offset={1} stopColor={color} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect width="100%" height="100%" fill={`url(#${id})`} />
      </Svg>
    </View>;
}

const styles = StyleSheet.create({ fade: { position: 'absolute' } });
