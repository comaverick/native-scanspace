import React, { Children, Fragment, isValidElement } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Icon } from '@/components/ui/Icon';
import { Spacing, Type } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';

/**
 * Minimal hairline-separated editorial list (Apple Store style — sits directly on the
 * clean canvas instead of wrapping content in heavy Settings-gray boxes).
 */
export function GroupedSection({
  header,
  footer,
  children,
  style,
  separatorInset = 0
}) {
  const {
    colors
  } = useShopTheme();
  const rows = Children.toArray(children).filter(isValidElement);
  return <View style={[styles.section, style]}>
      {header ? <Text style={[styles.header, {
      color: colors.muted
    }]}>{header}</Text> : null}
      <View style={[styles.listWrap, {
      borderTopColor: colors.line,
      borderBottomColor: colors.line
    }]}>
        {rows.map((row, index) => <Fragment key={row.key ?? index}>
            {index > 0 && <View style={[styles.separator, {
          marginLeft: row.props?.separatorInset ?? separatorInset,
          backgroundColor: colors.line
        }]} />}
            {row}
          </Fragment>)}
      </View>
      {footer ? <Text style={[styles.footer, {
      color: colors.muted
    }]}>{footer}</Text> : null}
    </View>;
}

/**
 * Clean minimal row with understated monochrome SF Symbol / Ionicon, clear hierarchy,
 * optional trailing value, checkmark, or chevron.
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
  const content = <>
      {leading}
      {sf || icon ? <View style={styles.iconWrap}>
          <Icon sf={sf} ion={icon} size={20} weight="regular" color={iconColor || (destructive ? colors.danger : colors.ink)} />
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
      {value != null ? <Text style={[Type.subhead, {
      color: colors.muted
    }]} numberOfLines={1}>
          {value}
        </Text> : null}
      {trailing}
      {checked ? <Icon sf="checkmark" ion="checkmark" size={18} weight="semibold" color={colors.accent} /> : null}
      {chevron ? <Icon sf="chevron.right" ion="chevron-forward" size={14} weight="semibold" color={colors.tertiary} /> : null}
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
    opacity: 0.6
  }, disabled && {
    opacity: 0.4
  }]}>
      {content}
    </Pressable>;
}

/** Editorial section heading with optional minimal action link. */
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
      <View style={{
      flex: 1,
      gap: 2
    }}>
        <Text style={[Type.title2, {
        color: colors.ink
      }]}>{title}</Text>
        {subtitle ? <Text style={[Type.subhead, {
        color: colors.muted
      }]}>{subtitle}</Text> : null}
      </View>
      {actionLabel ? <Pressable onPress={onAction} hitSlop={10} accessibilityRole="button">
          {({
        pressed
      }) => <Text style={[Type.subhead, {
        color: colors.accent,
        fontWeight: '600',
        opacity: pressed ? 0.5 : 1
      }]}>{actionLabel}</Text>}
        </Pressable> : null}
    </View>;
}

/** Calm minimal empty state. */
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
      <Icon sf={sf} ion={icon} size={38} weight="light" color={colors.tertiary} />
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
    gap: 8
  },
  header: {
    ...Type.caption2,
    textTransform: 'uppercase',
    letterSpacing: 0.6
  },
  footer: {
    ...Type.footnote
  },
  listWrap: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth
  },
  separator: {
    height: StyleSheet.hairlineWidth
  },
  row: {
    minHeight: 50,
    paddingVertical: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  iconWrap: {
    width: 24,
    alignItems: 'center',
    justifyContent: 'center'
  },
  rowText: {
    flex: 1,
    gap: 2
  },
  rowTitle: {
    fontWeight: '500'
  },
  headingRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 12
  },
  empty: {
    alignItems: 'center',
    gap: 10,
    paddingVertical: 52,
    paddingHorizontal: Spacing.xl
  }
});
