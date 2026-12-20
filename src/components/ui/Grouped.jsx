import React, { Children, Fragment, isValidElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon } from '@/components/ui/Icon';
import { Fonts, Radii, Spacing, Type } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';

/**
 * Native iOS Inset Grouped section (UITableView.Style.insetGrouped).
 * Wraps rows inside a crisp continuous-corner surface card with aligned
 * quiet monochrome icons and inset hairlines.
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
        const inset = row.props?.separatorInset ?? separatorInset ?? (hasIcon ? 48 : 16);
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
 * Clean iOS Inset Grouped List Row with aligned 20px quiet monochrome icon column,
 * press highlight, tabular trailing value, checkmark, and disclosure chevron.
 */
export function ListRow({
  sf,
  icon,
  iconColor,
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
  const resolvedIconColor = iconColor || (destructive ? colors.danger : colors.muted);

  const content = <>
      {leading}
      {sf || icon ? <View style={styles.iconCol}>
          <Icon sf={sf} ion={icon} size={18} strokeWidth={1.5} color={resolvedIconColor} />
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
      {checked ? <Icon sf="checkmark" ion="checkmark" size={16} strokeWidth={1.75} color={colors.accent} /> : null}
      {chevron ? <Icon sf="chevron.right" ion="chevron-forward" size={14} strokeWidth={1.5} color={colors.tertiary} /> : null}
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

/** Section heading with optional inline disclosure link. */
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
          <Icon sf="chevron.right" ion="chevron-forward" size={14} strokeWidth={1.5} color={colors.accent} />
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
        <Icon sf={sf} ion={icon} size={24} strokeWidth={1.5} color={colors.muted} />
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
    minHeight: 52,
    paddingHorizontal: Spacing.lg,
    paddingVertical: Spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md
  },
  iconCol: {
    width: 20,
    alignItems: 'center',
    justifyContent: 'center'
  },
  rowText: {
    flex: 1,
    gap: Spacing.xs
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
    gap: Spacing.xs
  },
  actionWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.xs
  },
  empty: {
    alignItems: 'center',
    gap: Spacing.md,
    paddingVertical: 48,
    paddingHorizontal: Spacing.xl
  },
  emptyGlyph: {
    width: 56,
    height: 56,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 4
  }
});
