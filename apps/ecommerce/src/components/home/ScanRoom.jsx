import React, { useContext, useEffect, useRef, useState } from 'react';
import { Image, Platform, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { GestureDetector, GestureHandlerRootView, usePanGesture } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useDerivedValue, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { Arrive, ArrivePage, Piece, RisingLine } from '@/components/home/Arrive';
import { PaintRow } from '@/components/PaintRow';
import { Button } from '@/components/ui/Button';
import { Icon } from '@/components/ui/Icon';
import { Motion, Radii, ShopColors, Type } from '@/constants/theme';
import { paintName } from '@/data/catalog';
import { sampleRoom, useScanSpaceStore } from '@/features/scanspace/store';
import { SchemeOf, useShopTheme } from '@/hooks/use-shop-theme';
import { mix, part } from '@/lib/scroll';

// The room as the scan sees it, and the room itself with its wall left open: what stands behind it is the wall's colour.
const POINTS = require('@/assets/store/scan/points.webp');
const ROOM = require('@/assets/store/scan/room.webp');
const GLOW = require('@/assets/store/scan/glow.webp');
const RING = require('@/assets/store/scan/ring.webp');
// The pictures are 760 wide. The furniture was drawn in 3D with the camera and the light of the photo. For each piece: its
// picture and the part of it that is not shade, the foot it stands on, where it stands at first and where it ends up.
const WIDTH = 760;
const SHAPE = WIDTH / 800;
const CHAIR = { photo: require('@/assets/store/scan/chair.webp'), name: 'armchair', box: [-26.7, 419.3, 435.3, 366.7], body: [2, 418, 286, 306], foot: [165, 680], first: [430, 728], home: [150, 680] };
const TABLE = { photo: require('@/assets/store/scan/table.webp'), name: 'coffee table', box: [294.7, 499.3, 426.7, 265.3], body: [348, 498, 272, 190], foot: [480, 650], first: [648, 726], home: [470, 640] };
// the eyes of the camera are this high in the picture: what stands lower is nearer, and so larger
const EYES = 43;
// a little smaller than life, so that there is floor left to move on
const SMALL = 0.86;
const BARE_WALL = '#B4ACA2';

const night = ShopColors.dark;
const FOLLOW = { dampingRatio: 1, duration: 650 };

/**
 * ScanSpace, told by scrolling: a line goes over a room that is only points in the dark and leaves the real room behind it,
 * a paint follows onto the wall, and a chair and a table move to their places. Then the wall can be given any of the `paints`
 * and the furniture put anywhere on the floor. All of it is done when the picture stands in the middle of the window, and it goes back with the page.
 */
export function ScanRoom({ paints, width, wide }) {
  const { colors } = useShopTheme();
  const around = useContext(ArrivePage);
  const { scroll, height, top, open, calm } = around;
  const wantProduct = useScanSpaceStore(s => s.wantProduct);
  const openRoom = useScanSpaceStore(s => s.openRoom);
  const [picked, setPicked] = useState(null);
  const paint = picked || paints.find(p => p.scanSpace.color.toLowerCase() === '#a0afa4') || paints[0];

  const deep = wide ? Math.min(440, width * 0.72) : width * 0.9;
  const y = useSharedValue(-1);
  const inside = useSharedValue(0);
  // (what arrives in here stands on this section, not on the page)
  const from = useDerivedValue(() => y.get() < 0 ? 1e6 : top.get() + y.get());
  // how much of the window's lower part the picture has climbed, in pictures: 1 when all of it is in the window
  const climbed = useDerivedValue(() => calm ? 9 : open.get() && y.get() >= 0 ? (scroll.get() + height - top.get() - y.get() - inside.get()) / deep : 0);
  const scan = useDerivedValue(() => calm ? 1 : withSpring(part(climbed.get(), 0.4, 0.9), FOLLOW));
  const coat = useDerivedValue(() => calm ? 1 : withSpring(part(climbed.get(), 0.8, 1.15), FOLLOW));

  const chair = useDerivedValue(() => calm ? 1 : withSpring(part(climbed.get(), 1, 1.4), FOLLOW));
  const table = useDerivedValue(() => calm ? 1 : withSpring(part(climbed.get(), 1.1, 1.5), FOLLOW));
  const end = useDerivedValue(() => calm ? 1 : withSpring(part(climbed.get(), 1.45, 1.6), FOLLOW));

  const chairAt = useSharedValue(CHAIR.home);
  const tableAt = useSharedValue(TABLE.home);
  // something was moved by hand: from then on nobody has to be told
  const known = useSharedValue(0);
  const hint = useAnimatedStyle(() => ({ opacity: part(table.get(), 0.7, 1) * (1 - known.get()) }));

  // The frame's window moves in from the left and what is in it moves back by as much, so that it stands still.
  const drift = useDerivedValue(() => (deep - width / SHAPE) * (0.12 + (wide ? 0.72 : 0.62) * (calm ? 1 : part(climbed.get(), 0, 1.6))));
  const still = useAnimatedStyle(() => ({ transform: [{ translateY: drift.get() }] }));
  const seen = useAnimatedStyle(() => ({ transform: [{ translateX: (scan.get() - 1) * width }] }));
  const back = useAnimatedStyle(() => ({ transform: [{ translateX: (1 - scan.get()) * width }, { translateY: drift.get() }] }));
  const line = useAnimatedStyle(() => ({ opacity: part(scan.get(), 0, 0.04) * (1 - part(scan.get(), 0.96, 1)), transform: [{ translateX: scan.get() * width }] }));
  const wall = useAnimatedStyle(() => ({ transform: [{ translateX: (coat.get() - 1) * width }] }));
  const choice = useAnimatedStyle(() => ({ opacity: part(coat.get(), 0.6, 1), transform: [{ translateY: (1 - part(coat.get(), 0.6, 1)) * 12 }] }));

  const color = useSharedValue(paint.scanSpace.color);
  useEffect(() => {
    color.set(withTiming(paint.scanSpace.color, { duration: Motion.slow }));
  }, [color, paint]);
  const tint = useAnimatedStyle(() => ({ backgroundColor: color.get() }));

  // a paint that was picked here goes along into the room, as it does from a product's page
  const take = go => () => {
    if (picked) wantProduct(picked._id);
    go();
  };
  const sample = take(() => {
    openRoom(sampleRoom(), null);
    router.push('/scanspace/editor');
  });

  const picture = { width, height: width / SHAPE };
  const words = <View style={wide ? styles.words : styles.wordsBelow}>
      {wide ? <Arrive><RisingLine accessibilityRole="header" style={[Type.title1, styles.lineWide, { color: colors.ink }]}>Your own room,</RisingLine><RisingLine wait={120} style={[Type.title1, styles.lineWide, { color: colors.ink }]}>in ScanSpace</RisingLine></Arrive> : null}
      <View style={styles.steps}>
        {[[scan, 'Scan', 'With iPhone'], [coat, 'Paint', `In ${paintName(paint)}`], [table, 'Move', 'Furniture'], [end, 'Estimate', 'What to buy']].map(([clock, title, note]) => <Step key={title} clock={clock} title={title} note={note} colors={colors} half={wide && width < 500} />)}
      </View>
      <View style={styles.buttons}>
        <Button title="Open ScanSpace" onPress={take(() => router.push('/scanspace'))} style={styles.button} />
        <Button title="Try a sample" quiet onPress={sample} style={styles.button} />
      </View>
    </View>;

  return <ArrivePage value={{ ...around, top: from }}><View onLayout={event => y.set(event.nativeEvent.layout.y)} style={wide ? styles.wide : styles.tall}>
      {wide ? null : <Arrive><RisingLine accessibilityRole="header" style={[Type.title2, { color: colors.ink }]}>Your own room, in ScanSpace</RisingLine></Arrive>}
      <View onLayout={event => inside.set(event.nativeEvent.layout.y)} style={[styles.frame, { width, height: deep }]}>
        <View accessible accessibilityRole="image" accessibilityLabel={`A living room, first as the points of a scan, then with its wall in ${paintName(paint)}`} style={styles.window}>
          <Animated.Image source={POINTS} fadeDuration={0} style={[picture, still]} />
          <Animated.View style={[styles.window, seen]}>
            <Animated.View style={[picture, styles.bare, back]}>
              <Animated.View style={[StyleSheet.absoluteFill, wall]}><Animated.View style={[styles.fill, tint]} /></Animated.View>
              <Image source={ROOM} fadeDuration={0} style={styles.fill} />
            </Animated.View>
          </Animated.View>
          <Animated.View style={[styles.line, line]}><Image source={GLOW} fadeDuration={0} resizeMode="stretch" style={styles.glow} /></Animated.View>
        </View>
        <GestureHandlerRootView pointerEvents="box-none" style={styles.window}>
          <Animated.View pointerEvents="box-none" style={[picture, still]}>
            <Movable {...CHAIR} size={width / WIDTH} here={chair} at={chairAt} other={tableAt} known={known} />
            <Movable {...TABLE} size={width / WIDTH} here={table} at={tableAt} other={chairAt} known={known} />
          </Animated.View>
        </GestureHandlerRootView>
        <Animated.View pointerEvents="none" style={[styles.hint, hint]}>
          <Icon sf="arrow.up.and.down.and.arrow.left.and.right" ion="move-outline" size={16} strokeWidth={2} color={night.tool} />
          <Text style={[Type.subhead, Type.medium, { color: night.ink }]}>Drag the furniture</Text>
        </Animated.View>
        <SchemeOf value="dark">
          <Animated.View style={[styles.choice, choice]}><PaintRow paints={paints} chosenColor={paint.scanSpace.color} onChoose={setPicked} style={styles.paints} /></Animated.View>
        </SchemeOf>
      </View>
      {wide ? words : <Arrive><Piece>{words}</Piece></Arrive>}
    </View></ArrivePage>;
}

/** The nearest place on the floor to [x, y] where a piece can stand: before the sofa, in the picture, and not in the `other` one. */
function placeOnFloor(x, y, other) {
  'worklet';
  const clear = (px, py) => {
    const cx = Math.min(664, Math.max(96, px));
    return [cx, Math.min(735, Math.max(580 + Math.max(0, 0.155 * (cx - 285)), py))];
  };
  const apart = ([px, py]) => {
    const near = (other[1] - EYES) / 620;
    const dx = (px - other[0]) / near;
    const dy = (py - other[1]) / near / 0.5;
    return [dx, dy, Math.hypot(dx, dy), near];
  };
  const wish = clear(x, y);
  const [dx, dy, gap, near] = apart(wish);
  if (gap >= 144) return wish;
  if (gap < 1) return null;
  // round the other one
  const beside = clear(other[0] + dx / gap * 145 * near, other[1] + dy / gap * 145 * near * 0.5);
  return apart(beside)[2] < 130 ? null : beside;
}

// a mouse does not scroll by dragging, so it can take a piece in any direction; a finger that goes up or down scrolls the page
const MOUSE = Platform.OS === 'web' && typeof window !== 'undefined' && Boolean(window.matchMedia?.('(hover: hover) and (pointer: fine)').matches);

/** A piece of furniture that goes to its place with `here`, and then anywhere on the floor with a finger or the mouse. */
function Movable({ photo, name, box, body, foot, first, size, here, at, other, known }) {
  const grip = useSharedValue([0, 0]);
  const held = useSharedValue(0);
  const drag = usePanGesture({
    activeOffsetX: MOUSE ? [-2, 2] : [-6, 6],
    activeOffsetY: MOUSE ? [-2, 2] : undefined,
    failOffsetY: MOUSE ? undefined : [-12, 12],
    onActivate: event => {
      const [x, y] = at.get();
      grip.set([x - event.translationX / size, y - event.translationY / size]);
      held.set(withTiming(1, { duration: Motion.fast }));
      known.set(withTiming(1, { duration: Motion.normal }));
    },
    onUpdate: event => {
      const [x, y] = grip.get();
      const place = placeOnFloor(x + event.translationX / size, y + event.translationY / size, other.get());
      if (place) at.set(place);
    },
    onFinalize: () => {
      held.set(withTiming(0, { duration: Motion.normal }));
    }
  });
  // Gesture Handler 3.3 forgets `touchAction` in a browser when it takes the settings above, and a finger put down here could
  // then not scroll the page. So it is said once more after each time they are taken.
  const handle = useRef(null);
  useEffect(() => {
    if (Platform.OS === 'web' && handle.current) handle.current.style.touchAction = 'pan-y';
  });
  const move = useAnimatedStyle(() => {
    const x = mix(first[0], at.get()[0], here.get());
    const y = mix(first[1], at.get()[1], here.get());
    return {
      // (the nearer one stands in front)
      zIndex: Math.round(y),
      opacity: part(here.get(), 0, 0.12),
      transform: [{ translateX: (x - foot[0]) * size }, { translateY: (y - foot[1]) * size }, { scale: SMALL * (y - EYES) / (foot[1] - EYES) }]
    };
  });
  // the ring on the floor: until something was moved, and then under what is held
  const ring = useAnimatedStyle(() => ({ opacity: Math.max(held.get(), part(here.get(), 0.7, 1) * (1 - known.get())) }));
  const inside = ([left, top, width, height]) => ({ left: (left - box[0]) * size, top: (top - box[1]) * size, width: width * size, height: height * size });
  return <Animated.View pointerEvents="box-none" style={[styles.piece, { left: box[0] * size, top: box[1] * size, width: box[2] * size, height: box[3] * size, transformOrigin: [(foot[0] - box[0]) * size, (foot[1] - box[1]) * size, 0] }, move]}>
      <Animated.Image source={RING} fadeDuration={0} style={[styles.piece, styles.through, inside([foot[0] - 210, foot[1] - 108, 420, 230]), ring]} />
      <Image source={photo} fadeDuration={0} draggable={false} style={[styles.fill, styles.through]} />
      <GestureDetector gesture={drag} touchAction="pan-y" userSelect="none">
        <Animated.View ref={handle} accessible accessibilityRole="image" accessibilityLabel={`The ${name}, which you can drag`} style={[styles.piece, styles.handle, inside(body)]} />
      </GestureDetector>
    </Animated.View>;
}

/** One thing ScanSpace does. Its bar fills up while the picture shows it. */
function Step({ clock, title, note, colors, half }) {
  const lit = useAnimatedStyle(() => ({ opacity: 0.45 + 0.55 * part(clock.get(), 0.1, 0.6) }));
  const mark = useAnimatedStyle(() => ({ transform: [{ scaleX: clock.get() }] }));
  return <View accessible accessibilityLabel={`${title}: ${note}`} style={[styles.step, half && styles.stepHalf]}>
      <View style={[styles.bar, { backgroundColor: colors.fillStrong }]}><Animated.View style={[styles.mark, mark]} /></View>
      <Animated.View style={lit}>
        <Text style={[Type.headline, { color: colors.ink }]} numberOfLines={1}>{title}</Text>
        <Text style={[Type.footnote, { color: colors.muted }]}>{note}</Text>
      </Animated.View>
    </View>;
}

const styles = StyleSheet.create({
  tall: { gap: 12 },
  wide: { flexDirection: 'row', alignItems: 'center', gap: '5%' },
  frame: { borderRadius: Radii.panel, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: night.background },
  fill: { width: '100%', height: '100%' },
  // (cut off here and not by the frame: a browser would scroll the frame when the colours in it are reached with the keyboard)
  window: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
  bare: { backgroundColor: BARE_WALL },
  line: { position: 'absolute', left: -1, top: 0, bottom: 0, width: 2, backgroundColor: night.tool },
  glow: { position: 'absolute', left: 2, top: 0, width: 64, height: '100%' },
  // the paints stand down the side, off the wall and the furniture
  choice: { position: 'absolute', right: 12, top: 12, padding: 8, borderRadius: Radii.cardSm, borderCurve: 'continuous', backgroundColor: night.bar },
  paints: { flexDirection: 'column', width: 36, height: 212, gap: 8 },
  piece: { position: 'absolute' },
  // (its shade must not lie over the other piece's handle)
  through: { pointerEvents: 'none' },
  handle: Platform.select({ web: { cursor: 'grab', userSelect: 'none' }, default: {} }),
  hint: { position: 'absolute', left: 12, top: 12, height: 40, paddingLeft: 12, paddingRight: 14, borderRadius: Radii.cardSm, borderCurve: 'continuous', backgroundColor: night.bar, flexDirection: 'row', alignItems: 'center', gap: 8 },
  words: { flex: 1, gap: 28 },
  wordsBelow: { gap: 20, paddingTop: 8 },
  lineWide: { fontSize: 34, lineHeight: 40 },
  steps: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 10, rowGap: 20 },
  step: { flexGrow: 1, flexShrink: 1, flexBasis: 0, gap: 10 },
  stepHalf: { flexBasis: '40%' },
  bar: { height: 3, borderRadius: 2, overflow: 'hidden' },
  mark: { flex: 1, backgroundColor: night.tool, transformOrigin: 'left' },
  // (one under the other where both do not fit)
  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  button: { flexGrow: 1, flexBasis: 148, paddingHorizontal: 12 }
});
