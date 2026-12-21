import { Platform } from 'react-native';

/**
 * Multirays — Native iOS Human Interface Guidelines palette.
 * Uses iOS systemGroupedBackground (#F2F2F7 / #000000) with crisp elevated
 * grouped cards (#FFFFFF / #1C1C1E), native Apple semantic accents,
 * and Multirays Deep Architectural Navy & Brushed Brass identity.
 */
export const ShopColors = {
  light: {
    background: '#F2F2F7',
    surface: '#FFFFFF',
    elevated: '#FFFFFF',
    fill: '#E9E9EE',
    fillStrong: '#D1D1D6',
    ink: '#1C1C1E',
    muted: '#636366',
    tertiary: '#8E8E93',
    line: 'rgba(60, 60, 67, 0.12)',
    // systemIndigo: one tint for the whole app, as Apple's guidelines ask
    accent: '#5856D6',
    accentHover: '#4B49C4',
    accentSoft: 'rgba(88, 86, 214, 0.12)',
    onAccent: '#FFFFFF',
    brandNavy: '#0F2D5E',
    brandBrass: '#DDB259',
    promoSurface: '#1C1C1E',
    promoInk: '#FFFFFF',
    promoMuted: 'rgba(255, 255, 255, 0.72)',
    promoEyebrow: '#DDB259',
    promoAction: '#FFFFFF',
    promoActionInk: '#1C1C1E',
    glass: 'rgba(249, 249, 251, 0.94)',
    glassBorder: 'rgba(60, 60, 67, 0.12)',
    overlay: 'rgba(0, 0, 0, 0.32)',
    success: '#248A3D',
    successSoft: 'rgba(36, 138, 61, 0.12)',
    danger: '#D70015',
    dangerSoft: 'rgba(215, 0, 21, 0.11)',
    warning: '#B25000',
    warningSoft: 'rgba(178, 80, 0, 0.12)',
    imageBackdrop: '#F2F2F7',
    tabBarBg: 'rgba(249, 249, 251, 0.94)'
  },
  dark: {
    background: '#000000',
    surface: '#1C1C1E',
    elevated: '#2C2C2E',
    fill: '#2C2C2E',
    fillStrong: '#3A3A3C',
    ink: '#FFFFFF',
    muted: '#AEAEB2',
    tertiary: '#8E8E93',
    line: 'rgba(84, 84, 88, 0.45)',
    accent: '#5E5CE6',
    accentHover: '#7472EA',
    accentSoft: 'rgba(94, 92, 230, 0.2)',
    onAccent: '#FFFFFF',
    brandNavy: '#0F2D5E',
    brandBrass: '#DDB259',
    promoSurface: '#2C2C2E',
    promoInk: '#FFFFFF',
    promoMuted: 'rgba(235, 235, 245, 0.68)',
    promoEyebrow: '#DDB259',
    promoAction: '#F2F2F7',
    promoActionInk: '#1C1C1E',
    glass: 'rgba(28, 28, 30, 0.94)',
    glassBorder: 'rgba(84, 84, 88, 0.45)',
    overlay: 'rgba(0, 0, 0, 0.62)',
    success: '#30D158',
    successSoft: 'rgba(48, 209, 88, 0.16)',
    danger: '#FF453A',
    dangerSoft: 'rgba(255, 69, 58, 0.16)',
    warning: '#FF9F0A',
    warningSoft: 'rgba(255, 159, 10, 0.16)',
    imageBackdrop: '#2C2C2E',
    tabBarBg: 'rgba(22, 22, 24, 0.94)'
  }
};

/** Continuous iOS squircle radii. */
export const Radii = {
  panel: 20,
  card: 16,
  cardSm: 12,
  row: 12,
  field: 12,
  chip: 10,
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
  section: 28
};

/**
 * Native Apple SF Pro on iOS (automatic optical sizing & UIKit cohesion);
 * clean Inter on Web & Android.
 */
const isIOS = Platform.OS === 'ios';

export const Fonts = {
  sans: isIOS ? undefined : 'Inter_400Regular',
  sansMedium: isIOS ? undefined : 'Inter_500Medium',
  sansSemi: isIOS ? undefined : 'Inter_600SemiBold',
  sansBold: isIOS ? undefined : 'Inter_700Bold',
  rounded: isIOS ? 'ui-rounded' : 'Inter_500Medium',
  mono: Platform.select({
    ios: 'Menlo',
    android: 'monospace',
    default: 'ui-monospace, SFMono-Regular, Menlo, monospace'
  })
};

/** Apple HIG Dynamic-Type-inspired scale. */
export const Type = {
  largeTitle: { fontFamily: Fonts.sansBold, fontSize: 30, lineHeight: 36, fontWeight: '700', letterSpacing: -0.5 },
  title1: { fontFamily: Fonts.sansBold, fontSize: 22, lineHeight: 28, fontWeight: '700', letterSpacing: -0.35 },
  title2: { fontFamily: Fonts.sansSemi, fontSize: 19, lineHeight: 24, fontWeight: '600', letterSpacing: -0.3 },
  title3: { fontFamily: Fonts.sansSemi, fontSize: 17, lineHeight: 22, fontWeight: '600', letterSpacing: -0.15 },
  headline: { fontFamily: Fonts.sansSemi, fontSize: 15, lineHeight: 21, fontWeight: '600', letterSpacing: 0 },
  body: { fontFamily: Fonts.sans, fontSize: 15, lineHeight: 22, fontWeight: '400', letterSpacing: 0 },
  callout: { fontFamily: Fonts.sans, fontSize: 15, lineHeight: 21, fontWeight: '400', letterSpacing: 0 },
  subhead: { fontFamily: Fonts.sans, fontSize: 14, lineHeight: 20, fontWeight: '400', letterSpacing: 0 },
  footnote: { fontFamily: Fonts.sans, fontSize: 13, lineHeight: 18, fontWeight: '400', letterSpacing: 0 },
  caption: { fontFamily: Fonts.sans, fontSize: 12, lineHeight: 16, fontWeight: '400', letterSpacing: 0 },
  caption2: { fontFamily: Fonts.sansSemi, fontSize: 11, lineHeight: 14, fontWeight: '600', letterSpacing: 0 },
  tabular: { fontVariant: ['tabular-nums'] }
};

export const Motion = {
  fast: 140,
  normal: 180,
  slow: 280
};

// Backwards-compatible exports
export const Colors = {
  light: {
    text: ShopColors.light.ink,
    background: ShopColors.light.background,
    backgroundElement: ShopColors.light.surface,
    backgroundSelected: ShopColors.light.accentSoft,
    textSecondary: ShopColors.light.muted
  },
  dark: {
    text: ShopColors.dark.ink,
    background: ShopColors.dark.background,
    backgroundElement: ShopColors.dark.surface,
    backgroundSelected: ShopColors.dark.accentSoft,
    textSecondary: ShopColors.dark.muted
  }
};
