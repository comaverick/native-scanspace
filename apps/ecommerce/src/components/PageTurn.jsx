import React, { useLayoutEffect, useRef } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { useReducedMotion } from 'react-native-reanimated';

// The pages from left to right, as the menu has them. A product lies just behind the list it is opened from.
const ORDER = { index: 0, 'products/index': 1, 'product/[id]': 1.5, scanspace: 2, 'reservations/index': 3 };
let last = null;

function Turn({ order, children }) {
  const here = useIsFocused();
  const calm = useReducedMotion();
  const box = useRef(null);
  useLayoutEffect(() => {
    if (!here || last === order) return;
    // The first page has an entrance of its own.
    if (last !== null && !calm) {
      box.current?.animate([{ opacity: 0, transform: `translateX(${order > last ? 40 : -40}px)` }, { opacity: 1, transform: 'none' }], { duration: 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    }
    last = order;
  }, [here, order, calm]);
  return <View style={styles.window}><View ref={box} style={styles.page}>{children}</View></View>;
}

/**
 * For a Stack's `screenLayout`: in a browser the page comes in from the side it has in the menu, under a bar that stays where
 * it is. A phone app has its own way of changing pages.
 */
export function pageTurn(tab) {
  if (Platform.OS !== 'web') return undefined;
  return function PageTurn({ route, children }) {
    const order = ORDER[tab ? `${tab}/${route.name}` : route.name];
    return order === undefined ? children : <Turn order={order}>{children}</Turn>;
  };
}

const styles = StyleSheet.create({ window: { flex: 1, overflow: 'hidden' }, page: { flex: 1 } });
