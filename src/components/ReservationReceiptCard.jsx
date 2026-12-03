import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Fonts, Radii, Spacing, Type } from '@/constants/theme';
import { formatPrice } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { isReservationHeld } from '@/store/reservationsStore';

export function formatPickupDeadline(isoDate) {
  const date = new Date(isoDate);
  if (!Number.isFinite(date.getTime())) return isoDate;
  return date.toLocaleString('en-PH', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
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

  return <View style={[styles.card, {
    backgroundColor: colors.surface
  }]}>
      {/* Quiet Status & Pay Note */}
      <View style={styles.topRow}>
        <View style={styles.statusRow}>
          <View style={[styles.statusDot, {
          backgroundColor: statusColor
        }]} />
          <Text style={[Type.footnote, styles.statusText, {
          color: statusColor
        }]}>
            {STATUS_LABELS[displayStatus] || displayStatus}
          </Text>
        </View>
        <Text style={[Type.caption, {
        color: colors.muted
      }]}>Pay at Pickup</Text>
      </View>

      {/* Monospace Pickup Reference */}
      <View style={styles.refBlock}>
        <Text style={[Type.caption2, {
        color: colors.muted,
        letterSpacing: 0.6
      }]}>PICKUP REFERENCE</Text>
        <Text selectable style={[styles.refNumber, {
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
          <Text style={[Type.caption, {
          color: colors.muted
        }]}>Branch</Text>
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
            <Text style={[Type.footnote, styles.detailValue, {
            color: colors.ink
          }]}>
              {formatPickupDeadline(reservation.pickupAt)}
            </Text>
          </View>
          <View style={styles.metaCol}>
            <Text style={[Type.caption, {
            color: colors.muted
          }]}>Hold Expires</Text>
            <Text style={[Type.footnote, styles.detailValue, {
            color: held ? colors.accent : colors.muted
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
            <View style={{
          flex: 1,
          gap: 2
        }}>
              <Text style={[Type.subhead, styles.itemName, {
            color: colors.ink
          }]}>{item.name}</Text>
              <Text style={[Type.caption, {
            color: colors.muted
          }]}>
                {item.quantity} × {formatPrice(item.unitPrice)} / {item.unit || 'unit'}
              </Text>
            </View>
            <Text style={[Type.subhead, styles.itemTotal, {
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
        <Text style={[Type.title3, styles.totalValue, {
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
    gap: 14
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: Radii.pill
  },
  statusText: {
    fontWeight: '600'
  },
  refBlock: {
    gap: 3
  },
  refNumber: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: 0.4
  },
  detailsBlock: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 14,
    gap: 12
  },
  detailLine: {
    gap: 2
  },
  detailValue: {
    fontWeight: '600'
  },
  metaSplit: {
    flexDirection: 'row',
    gap: 12
  },
  metaCol: {
    flex: 1,
    gap: 2
  },
  itemsList: {
    borderTopWidth: StyleSheet.hairlineWidth
  },
  itemRow: {
    paddingVertical: 11,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12
  },
  itemName: {
    fontWeight: '600'
  },
  itemTotal: {
    fontWeight: '600'
  },
  totalRow: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 13,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center'
  },
  totalValue: {
    fontWeight: '700'
  }
});
