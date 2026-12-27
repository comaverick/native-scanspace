import { Platform } from 'react-native';

/**
 * The Workbench look, shared with the staff site: photos first on a warm ground, the logo's navy for buttons, and the
 * orange of the tools for what is chosen. Dark mode is warm charcoal.
 */
export const ShopColors = {
  light: {
    background: '#F1EEEA',
    surface: '#FFFFFF',
    elevated: '#FFFFFF',
    fill: '#E8E4DD',
    fillStrong: '#D3CDC3',
    ink: '#1D1F22',
    muted: '#5C5D62',
    tertiary: '#69696D',
    line: 'rgba(29, 31, 34, 0.12)',
    // accent under white text, link for text and icons
    accent: '#0F2D5E',
    link: '#1B4FA0',
    accentSoft: '#E1E9F6',
    onAccent: '#FFFFFF',
    tool: '#F0692A',
    onTool: '#22100A',
    // under the white number of the iPhone's own tab bar badge
    toolDeep: '#C44E12',
    // behind the goods: the grey of the product photos, and the wall behind the tools on the bench
    studio: '#DCDDE0',
    bench: '#DADBDD',
    benchWide: '#EDEEF0',
    brandNavy: '#0F2D5E',
    brandBrass: '#DDB259',
    glass: 'rgba(255, 255, 255, 0.94)',
    glassBorder: 'rgba(29, 31, 34, 0.1)',
    overlay: 'rgba(0, 0, 0, 0.32)',
    success: '#1C6B3C',
    successSoft: '#DFF0E4',
    danger: '#C4001A',
    dangerSoft: '#FDE8EA',
    warning: '#7A4F00',
    warningSoft: '#FAEED3',
    bar: 'rgba(255, 255, 255, 0.78)'
  },
  dark: {
    background: '#161514',
    surface: '#242220',
    elevated: '#2F2C2A',
    fill: '#35322F',
    fillStrong: '#4C4843',
    ink: '#F7F4EF',
    muted: '#ADA8A1',
    tertiary: '#9A958E',
    line: 'rgba(247, 244, 239, 0.14)',
    accent: '#2F64B8',
    link: '#9CC2FA',
    accentSoft: '#1C2F4D',
    onAccent: '#FFFFFF',
    tool: '#F0692A',
    onTool: '#22100A',
    toolDeep: '#C44E12',
    studio: '#383633',
    bench: '#302E2B',
    benchWide: '#35322E',
    brandNavy: '#0F2D5E',
    brandBrass: '#DDB259',
    glass: 'rgba(44, 42, 40, 0.94)',
    glassBorder: 'rgba(247, 244, 239, 0.14)',
    overlay: 'rgba(0, 0, 0, 0.62)',
    success: '#6FD694',
    successSoft: '#1B3525',
    danger: '#FF8A84',
    dangerSoft: '#401D1E',
    warning: '#F0C56B',
    warningSoft: '#362B12',
    bar: 'rgba(44, 42, 40, 0.8)'
  }
};

/** Corners: a sheet or a large picture, a card, a small picture, and the shelf label. */
export const Radii = {
  panel: 20,
  card: 16,
  cardSm: 12,
  row: 12,
  field: 16,
  chip: 12,
  tag: 6,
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

/** Hanken Grotesk: built into the phone app by app.json, and loaded in a browser by lib/webFont. Its digits are all one width. */
export const Fonts = {
  sans: 'Hanken Grotesk',
  mono: Platform.select({
    ios: 'Menlo',
    android: 'monospace',
    default: 'ui-monospace, SFMono-Regular, Menlo, monospace'
  })
};

const text = (fontSize, lineHeight, fontWeight = '400', letterSpacing = 0) => ({ fontFamily: Fonts.sans, fontSize, lineHeight, fontWeight, letterSpacing });

export const Type = {
  display: text(48, 52, '600', -0.8),
  largeTitle: text(34, 38, '600', -0.4),
  title1: text(26, 32, '600', -0.2),
  title2: text(22, 28, '600', -0.1),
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
  normal: 180,
  slow: 280
};
