import { Platform } from 'react-native';

/**
 * A workshop in the evening: warm dark grounds, the light on the goods, and the orange of the tools on what you press.
 * `light` is the same shop by day, for who chooses it.
 */
export const ShopColors = {
  dark: {
    background: '#171513',
    surface: '#23201D',
    elevated: '#2A2623',
    fill: '#2F2B27',
    fillStrong: '#4A433C',
    ink: '#F7F3ED',
    muted: '#ACA59B',
    tertiary: '#9A9288',
    line: 'rgba(247, 243, 237, 0.14)',
    // accent under dark text, link for text and icons
    accent: '#FF7D38',
    onAccent: '#1D0F06',
    link: '#FFA672',
    accentSoft: '#3B2618',
    tool: '#FF7D38',
    onTool: '#1D0F06',
    // under the white number of the iPhone's own tab bar badge
    toolDeep: '#C44E12',
    // behind the goods, where the lit ground (assets/store/bench/plate) is not drawn
    studio: '#38322D',
    brandNavy: '#0F2D5E',
    brandBrass: '#DDB259',
    glass: 'rgba(42, 38, 35, 0.96)',
    glassBorder: 'rgba(255, 255, 255, 0.08)',
    overlay: 'rgba(0, 0, 0, 0.6)',
    success: '#6FD694',
    successSoft: '#1D3325',
    danger: '#FF8A84',
    dangerSoft: '#41201E',
    warning: '#F0C56B',
    warningSoft: '#372C14',
    bar: '#2A2623'
  },
  light: {
    background: '#F6F3EE',
    surface: '#FFFFFF',
    elevated: '#FFFFFF',
    fill: '#EAE5DD',
    fillStrong: '#CDC5B9',
    ink: '#1B1815',
    muted: '#5F5850',
    tertiary: '#6B645B',
    line: 'rgba(27, 24, 21, 0.12)',
    accent: '#FF7D38',
    onAccent: '#1D0F06',
    link: '#A8420C',
    accentSoft: '#FCE6D8',
    tool: '#FF7D38',
    onTool: '#1D0F06',
    toolDeep: '#C44E12',
    studio: '#E9E4DB',
    brandNavy: '#0F2D5E',
    brandBrass: '#DDB259',
    glass: 'rgba(255, 255, 255, 0.96)',
    glassBorder: 'rgba(27, 24, 21, 0.1)',
    overlay: 'rgba(0, 0, 0, 0.4)',
    success: '#1C7A45',
    successSoft: '#DFF0E4',
    danger: '#C4001A',
    dangerSoft: '#FDE8EA',
    warning: '#7A4F00',
    warningSoft: '#FAEED3',
    bar: '#FFFFFF'
  }
};

/** Corners: a sheet, a card or picture, a small picture, and what you press or type in. */
export const Radii = {
  panel: 28,
  card: 20,
  cardSm: 14,
  field: 14,
  control: 14,
  pill: 999
};

/** 4px spacing scale. */
export const Spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  section: 32
};

/** Instrument Sans: built into the phone app by app.json, and loaded in a browser by lib/webFont. */
export const Fonts = {
  // a browser shows its own plain letters until ours have come
  sans: Platform.OS === 'web' ? '"Instrument Sans", system-ui, sans-serif' : 'Instrument Sans',
  mono: Platform.select({
    ios: 'Menlo',
    android: 'monospace',
    default: 'ui-monospace, SFMono-Regular, Menlo, monospace'
  })
};

const text = (fontSize, lineHeight, fontWeight = '400', letterSpacing = 0) => ({ fontFamily: Fonts.sans, fontSize, lineHeight, fontWeight, letterSpacing });

export const Type = {
  largeTitle: text(34, 40, '600', -0.7),
  title1: text(28, 34, '600', -0.4),
  title2: text(22, 28, '600', -0.2),
  title3: text(18, 24, '600'),
  headline: text(16, 22, '600'),
  body: text(16, 24),
  callout: text(16, 22),
  subhead: text(15, 20),
  footnote: text(13, 18),
  caption: text(12, 16),
  caption2: text(12, 16, '600'),
  medium: { fontWeight: '500' },
  semi: { fontWeight: '600' },
  tabular: { fontVariant: ['tabular-nums'] }
};

export const Motion = {
  fast: 140,
  normal: 200,
  slow: 320
};
