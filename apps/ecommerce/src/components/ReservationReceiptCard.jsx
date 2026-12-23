import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Fonts, Radii, Spacing, Type } from '@/constants/theme';
import { formatPrice } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { isReservationHeld } from '@/store/reservationsStore';

function formatPickupDeadline(isoDate) {
  const date = new Date(isoDate);
  if (!Number.isFinite(date.getTime())) return isoDate;
  // The day, then the time below it
  const show = options => date.toLocaleString('en-PH', { timeZone: 'Asia/Manila', ...options });
  return `${show({ month: 'short', day: 'numeric', year: 'numeric' })}\n${show({ hour: 'numeric', minute: '2-digit' })}`;
}

const STATUS_LABELS = {
  ACTIVE: 'Stock Reserved',
  READY_FOR_PICKUP: 'Ready for Pickup',
  COMPLETED: 'Picked Up',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired'
};

export function ReservationReceiptCard({
  reservation,
  children
}) {
  const {
    colors
  } = useShopTheme();
  const held = isReservationHeld(reservation);
  const displayStatus = ['ACTIVE', 'READY_FOR_PICKUP'].includes(reservation.status) && !held ? 'EXPIRED' : reservation.status;
  const statusColor = held ? colors.success : displayStatus === 'EXPIRED' ? colors.warning : colors.muted;
  const statusBg = held ? colors.successSoft : displayStatus === 'EXPIRED' ? colors.warningSoft : colors.fill;

  return <View style={[styles.card, {
    backgroundColor: colors.surface
  }]}>
      {/* iOS Wallet-Style Status Pill & Payment Terms */}
      <View style={styles.topRow}>
        <View style={[styles.statusPill, {
        backgroundColor: statusBg
      }]}>
          <View style={[styles.statusDot, {
          backgroundColor: statusColor
        }]} />
          <Text style={[Type.caption2, {
          color: statusColor
        }]}>
            {STATUS_LABELS[displayStatus] || displayStatus}
          </Text>
        </View>
        <Text style={[Type.caption, {
        color: colors.tertiary
      }]}>Pay at Pickup</Text>
      </View>

      {/* Pickup Reference */}
      <View style={styles.refBlock}>
        <Text style={[Type.caption, {
        color: colors.muted
      }]}>Pickup Reference</Text>
        <Text selectable style={[styles.refNumber, Type.tabular, {
        color: colors.ink,
        fontFamily: Fonts.mono
      }]}>
          {reservation.reservationNumber}
        </Text>
      </View>

      {/* Branch & Schedule */}
      <View style={[styles.detailsBlock, {
      borderTopColor: colors.line
    }]}>
        <View style={styles.detailLine}>
          <View style={styles.branchHeading}>
            <Text style={[Type.caption, {
            color: colors.muted
          }]}>Branch</Text>
            {reservation.branch.code ? <Text style={[Type.caption2, Type.tabular, {
            color: colors.link
          }]}>
                {reservation.branch.code}
              </Text> : null}
          </View>
          <Text style={[Type.subhead, styles.detailValue, {
          color: colors.ink
        }]}>{reservation.branch.name}</Text>
          {reservation.branch.address ? <Text style={[Type.caption, {
          color: colors.muted
        }]}>{reservation.branch.address}</Text> : null}
        </View>

        <View style={styles.detailLine}>
          <Text style={[Type.caption, {
          color: colors.muted
        }]}>Pickup Name</Text>
          <Text style={[Type.subhead, styles.detailValue, {
          color: colors.ink
        }]}>
            {reservation.customerName}
            {reservation.customerPhone ? ` · ${reservation.customerPhone}` : ''}
          </Text>
        </View>

        <View style={styles.metaSplit}>
          <View style={styles.metaCol}>
            <Text style={[Type.caption, {
            color: colors.muted
          }]}>Scheduled</Text>
            <Text style={[Type.footnote, Type.tabular, styles.detailValue, {
            color: colors.ink
          }]}>
              {formatPickupDeadline(reservation.pickupAt)}
            </Text>
          </View>
          <View style={styles.metaCol}>
            <Text style={[Type.caption, {
            color: colors.muted
          }]}>Hold Expires</Text>
            <Text style={[Type.footnote, Type.tabular, styles.detailValue, {
            color: held ? colors.link : colors.muted
          }]}>
              {formatPickupDeadline(reservation.expiresAt)}
            </Text>
          </View>
        </View>
      </View>

      {/* Line Items */}
      <View style={[styles.itemsList, {
      borderTopColor: colors.line
    }]}>
        {reservation.items.map((item, idx) => <View key={item.productId} style={[styles.itemRow, idx > 0 && {
        borderTopWidth: StyleSheet.hairlineWidth,
        borderTopColor: colors.line
      }]}>
            <View style={styles.itemMeta}>
              <Text style={[Type.subhead, styles.itemName, {
            color: colors.ink
          }]}>{item.name}</Text>
              <Text style={[Type.caption, Type.tabular, {
            color: colors.muted
          }]}>
                {item.quantity} × {formatPrice(item.unitPrice)} / {item.unit || 'unit'}
              </Text>
            </View>
            <Text style={[Type.subhead, Type.tabular, styles.itemTotal, {
          color: colors.ink
        }]}>
              {formatPrice(item.total)}
            </Text>
          </View>)}
      </View>

      {/* Total */}
      <View style={[styles.totalRow, {
      borderTopColor: colors.line
    }]}>
        <Text style={[Type.subhead, {
        color: colors.muted
      }]}>Estimated Total</Text>
        <Text style={[Type.title3, Type.tabular, styles.totalValue, {
        color: colors.ink
      }]}>
          {formatPrice(reservation.total)}
        </Text>
      </View>

      {children}
    </View>;
}

const styles = StyleSheet.create({
  card: {
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    padding: Spacing.xl,
    gap: Spacing.lg
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md
  },
  statusPill: {
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: Radii.pill
  },
  refBlock: {
    gap: 4
  },
  refNumber: {
    fontSize: 20,
    lineHeight: 26,
    fontWeight: '600',
    letterSpacing: 0.3
  },
  detailsBlock: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: Spacing.lg,
    gap: Spacing.md
  },
  detailLine: {
    gap: 2
  },
  branchHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm
  },
  detailValue: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600'
  },
  metaSplit: {
    flexDirection: 'row',
    gap: Spacing.md
  },
  metaCol: {
    flex: 1,
    gap: 2
  },
  itemsList: {
    borderTopWidth: StyleSheet.hairlineWidth
  },
  itemRow: {
    paddingVertical: Spacing.md,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: Spacing.md
  },
  itemMeta: {
    flex: 1,
    gap: 2
  },
  itemName: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500'
  },
  itemTotal: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600'
  },
  totalRow: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: Spacing.md,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center'
  },
  totalValue: {
    fontFamily: Fonts.sansBold,
    fontWeight: '700'
  }
});
