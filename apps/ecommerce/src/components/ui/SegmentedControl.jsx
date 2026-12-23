import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { Fonts, Motion, Type } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';

const EASE_OUT = Easing.bezier(0.22, 1, 0.36, 1);

/**
 * Authentic iOS UISegmentedControl with 2px inset sliding pill thumb
 * and crisp ease-out motion.
 */
export function SegmentedControl({
  segments,
  selectedIndex,
  onChange,
  style
}) {
  const {
    colors,
    isDark
  } = useShopTheme();
  const [trackWidth, setTrackWidth] = useState(0);
  const count = Math.max(segments.length, 1);
  const segWidth = trackWidth > 0 ? (trackWidth - 4) / count : 0;
  const translateX = useSharedValue(selectedIndex * segWidth);

  useEffect(() => {
    if (segWidth > 0) {
      translateX.set(withTiming(selectedIndex * segWidth, {
        duration: Motion.normal,
        easing: EASE_OUT
      }));
    }
  }, [selectedIndex, segWidth, translateX]);

  const thumbStyle = useAnimatedStyle(() => ({
    transform: [{
      translateX: translateX.get()
    }]
  }));

  return <View onLayout={e => setTrackWidth(e.nativeEvent.layout.width)} style={[styles.track, {
    backgroundColor: colors.fill
  }, style]}>
      {segWidth > 0 && <Animated.View pointerEvents="none" style={[styles.thumb, thumbStyle, {
      width: segWidth,
      backgroundColor: isDark ? '#636366' : '#FFFFFF'
    }, !isDark && styles.thumbShadow]} />}
      {segments.map((label, index) => {
      const active = index === selectedIndex;
      return <Pressable key={label} onPress={() => {
        if (!active) {
          haptics.select();
          onChange(index);
        }
      }} accessibilityRole="tab" accessibilityState={{
        selected: active
      }} style={styles.segment}>
            <Text style={[styles.label, Type.tabular, {
          color: colors.ink,
          fontFamily: active ? Fonts.sansSemi : Fonts.sansMedium,
          fontWeight: active ? '600' : '500',
          opacity: active ? 1 : 0.72
        }]} numberOfLines={1}>
              {label}
            </Text>
          </Pressable>;
    })}
    </View>;
}

const styles = StyleSheet.create({
  track: {
    height: 44,
    borderRadius: 22,
    borderCurve: 'continuous',
    padding: 2,
    flexDirection: 'row',
    position: 'relative'
  },
  thumb: {
    position: 'absolute',
    top: 2,
    left: 2,
    bottom: 2,
    borderRadius: 20,
    borderCurve: 'continuous'
  },
  thumbShadow: Platform.select({
    ios: {
      shadowColor: '#000',
      shadowOpacity: 0.12,
      shadowRadius: 3,
      shadowOffset: {
        width: 0,
        height: 1
      }
    },
    android: {
      elevation: 2
    },
    default: {
      boxShadow: '0 1px 3px rgba(0, 0, 0, 0.12)'
    }
  }),
  segment: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1
  },
  label: {
    fontSize: 15,
    lineHeight: 20
  }
});
