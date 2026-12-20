import React, { Children, Fragment, isValidElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon } from '@/components/ui/Icon';
import { Fonts, Radii, Spacing, Type } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';

/**
 * Native iOS Inset Grouped section (UITableView.Style.insetGrouped).
 * Wraps rows inside a crisp continuous-corner white / #1C1C1E card over
 * #F2F2F7 / #000000 canvas with inset hairlines and Apple-style headers/footers.
 */
export function GroupedSection({
  header,
  footer,
  children,
  style,
  separatorInset
}) {
  const {
    colors
  } = useShopTheme();
  const rows = Children.toArray(children).filter(isValidElement);
  return <View style={[styles.section, style]}>
      {header ? <Text style={[styles.header, {
      color: colors.muted
    }]}>{header}</Text> : null}
      <View style={[styles.card, {
      backgroundColor: colors.surface
    }]}>
        {rows.map((row, index) => {
        const hasIcon = Boolean(row.props?.sf || row.props?.icon);
        const inset = row.props?.separatorInset ?? separatorInset ?? (hasIcon ? 58 : 16);
        return <Fragment key={row.key ?? index}>
              {index > 0 && <View style={[styles.separator, {
            marginLeft: inset,
            backgroundColor: colors.line
          }]} />}
              {row}
            </Fragment>;
      })}
      </View>
      {footer ? <Text style={[styles.footer, {
      color: colors.tertiary
    }]}>{footer}</Text> : null}
    </View>;
}

/**
 * Native iOS Inset Grouped List Row with optional tinted 30x30 squircle icon badge,
 * press-highlight fill, tabular value, checkmark, and disclosure chevron.
 */
export function ListRow({
  sf,
  icon,
  iconColor,
  iconBg,
  leading,
  title,
  subtitle,
  value,
  trailing,
  chevron = false,
  checked = false,
  destructive = false,
  onPress,
  disabled,
  accessibilityLabel
}) {
  const {
    colors
  } = useShopTheme();
  const resolvedIconColor = iconColor || (destructive ? colors.danger : colors.ink);
  const resolvedIconBg = iconBg || (destructive ? colors.dangerSoft : iconColor === colors.accent ? colors.accentSoft : colors.fill);

  const content = <>
      {leading}
      {sf || icon ? <View style={[styles.iconBadge, {
      backgroundColor: resolvedIconBg
    }]}>
          <Icon sf={sf} ion={icon} size={16} weight="medium" color={resolvedIconColor} />
        </View> : null}
      <View style={styles.rowText}>
        <Text style={[Type.body, styles.rowTitle, {
        color: destructive ? colors.danger : colors.ink
      }]} numberOfLines={2}>
          {title}
        </Text>
        {subtitle ? <Text style={[Type.footnote, {
        color: colors.muted
      }]} numberOfLines={3}>
            {subtitle}
          </Text> : null}
      </View>
      {value != null ? <Text style={[Type.subhead, Type.tabular, {
      color: colors.muted
    }]} numberOfLines={1}>
          {value}
        </Text> : null}
      {trailing}
      {checked ? <Icon sf="checkmark" ion="checkmark" size={17} weight="semibold" color={colors.accent} /> : null}
      {chevron ? <Icon sf="chevron.right" ion="chevron-forward" size={13} weight="semibold" color={colors.tertiary} /> : null}
    </>;

  if (!onPress) {
    return <View style={styles.row}>{content}</View>;
  }
  return <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{
    selected: checked,
    disabled
  }} style={({
    pressed
  }) => [styles.row, pressed && {
    backgroundColor: colors.fill
  }, disabled && {
    opacity: 0.4
  }]}>
      {content}
    </Pressable>;
}

/** Apple Store / App Store section heading with optional inline disclosure link. */
export function SectionHeading({
  title,
  subtitle,
  actionLabel,
  onAction,
  style
}) {
  const {
    colors
  } = useShopTheme();
  return <View style={[styles.headingRow, style]}>
      <View style={styles.headingCopy}>
        <Text style={[Type.title2, {
        color: colors.ink
      }]}>{title}</Text>
        {subtitle ? <Text style={[Type.footnote, {
        color: colors.muted
      }]}>{subtitle}</Text> : null}
      </View>
      {actionLabel ? <Pressable onPress={onAction} hitSlop={10} accessibilityRole="button" style={({
      pressed
    }) => [styles.actionWrap, pressed && {
      opacity: 0.55
    }]}>
          <Text style={[Type.subhead, {
        color: colors.accent,
        fontFamily: Fonts.sansMedium,
        fontWeight: '500'
      }]}>{actionLabel}</Text>
          <Icon sf="chevron.right" ion="chevron-forward" size={12} weight="semibold" color={colors.accent} />
        </Pressable> : null}
    </View>;
}

/** Calm iOS ContentUnavailableView-style empty state. */
export function EmptyState({
  sf = 'magnifyingglass',
  icon = 'search-outline',
  title,
  message,
  action
}) {
  const {
    colors
  } = useShopTheme();
  return <View style={styles.empty}>
      <View style={[styles.emptyGlyph, {
      backgroundColor: colors.fill
    }]}>
        <Icon sf={sf} ion={icon} size={28} weight="medium" color={colors.tertiary} />
      </View>
      <Text style={[Type.title3, {
      color: colors.ink,
      textAlign: 'center'
    }]}>{title}</Text>
      {message ? <Text style={[Type.subhead, {
      color: colors.muted,
      textAlign: 'center',
      maxWidth: 280
    }]}>{message}</Text> : null}
      {action}
    </View>;
}

const styles = StyleSheet.create({
  section: {
    gap: Spacing.sm
  },
  header: {
    ...Type.footnote,
    fontFamily: Fonts.sansMedium,
    fontWeight: '500',
    paddingLeft: Spacing.lg
  },
  footer: {
    ...Type.caption,
    paddingHorizontal: Spacing.lg
  },
  card: {
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    overflow: 'hidden'
  },
  separator: {
    height: StyleSheet.hairlineWidth
  },
  row: {
    minHeight: 50,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md
  },
  iconBadge: {
    width: 30,
    height: 30,
    borderRadius: 8,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center'
  },
  rowText: {
    flex: 1,
    gap: 2
  },
  rowTitle: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500'
  },
  headingRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: Spacing.md
  },
  headingCopy: {
    flex: 1,
    gap: 2
  },
  actionWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
    paddingBottom: 2
  },
  empty: {
    alignItems: 'center',
    gap: Spacing.md,
    paddingVertical: 48,
    paddingHorizontal: Spacing.xl
  },
  emptyGlyph: {
    width: 60,
    height: 60,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4
  }
});
