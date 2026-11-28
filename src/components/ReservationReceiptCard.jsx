import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Radii, Spacing } from '@/constants/theme';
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
  ACTIVE: 'Stock reserved',
  READY_FOR_PICKUP: 'Ready for pickup',
  COMPLETED: 'Picked up',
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
  return <View style={[styles.card, {
    backgroundColor: colors.background,
    borderColor: colors.line
  }]}>
      <View style={styles.topRow}>
        <View style={[styles.statusBadge, {
        backgroundColor: held ? colors.successSoft : colors.surface
      }]}>
          <Text style={[styles.statusText, {
          color: held ? colors.success : colors.muted
        }]}>
            {STATUS_LABELS[displayStatus] || displayStatus}
          </Text>
        </View>
        <Text style={[styles.payNote, {
        color: colors.muted
      }]}>
          Pay at pickup
        </Text>
      </View>

      <Text style={[styles.refNumber, {
      color: colors.ink
    }]}>
        {reservation.reservationNumber}
      </Text>

      <View style={styles.branchRow}>
        <Ionicons name="location-outline" size={20} color={colors.accent} />
        <View style={{
        flex: 1,
        gap: 2
      }}>
          <Text style={[styles.branchName, {
          color: colors.ink
        }]}>
            {reservation.branch.name}
          </Text>
          {reservation.branch.address ? <Text style={[styles.branchSub, {
          color: colors.muted
        }]}>
              {reservation.branch.address}
            </Text> : null}
          {reservation.branch.phone ? <Text style={[styles.branchSub, {
          color: colors.muted
        }]}>
              {reservation.branch.phone}
            </Text> : null}
        </View>
      </View>

      <View style={styles.detailsGrid}>
        <View style={styles.detailRow}>
          <Text style={[styles.detailLabel, {
          color: colors.muted
        }]}>
            Pickup name
          </Text>
          <Text style={[styles.detailValue, {
          color: colors.ink
        }]}>
            {reservation.customerName}
            {reservation.customerPhone ? ` · ${reservation.customerPhone}` : ''}
          </Text>
        </View>
        <View style={styles.detailRow}>
          <Text style={[styles.detailLabel, {
          color: colors.muted
        }]}>
            Scheduled pickup
          </Text>
          <Text style={[styles.detailValue, {
          color: colors.ink
        }]}>
            {formatPickupDeadline(reservation.pickupAt)}
          </Text>
          <Text style={[styles.detailTz, {
          color: colors.muted
        }]}>
            Philippine time
          </Text>
        </View>
        <View style={styles.detailRow}>
          <Text style={[styles.detailLabel, {
          color: colors.muted
        }]}>
            Hold expires
          </Text>
          <Text style={[styles.detailValue, {
          color: colors.ink
        }]}>
            {formatPickupDeadline(reservation.expiresAt)}
          </Text>
          <Text style={[styles.detailTz, {
          color: colors.muted
        }]}>
            Philippine time
          </Text>
        </View>
      </View>

      <View style={styles.itemsList}>
        {reservation.items.map(item => <View key={item.productId} style={[styles.itemRow, {
        borderTopColor: colors.line
      }]}>
            <View style={{
          flex: 1,
          gap: 2
        }}>
              <Text style={[styles.itemName, {
            color: colors.ink
          }]}>
                {item.name}
              </Text>
              <Text style={[styles.itemQty, {
            color: colors.muted
          }]}>
                {item.quantity} × {formatPrice(item.unitPrice)} /{' '}
                {item.unit || 'unit'}
              </Text>
            </View>
            <Text style={[styles.itemTotal, {
          color: colors.ink
        }]}>
              {formatPrice(item.total)}
            </Text>
          </View>)}
      </View>

      <View style={[styles.totalRow, {
      borderTopColor: colors.line
    }]}>
        <Text style={[styles.totalLabel, {
        color: colors.muted
      }]}>
          Estimated total
        </Text>
        <Text style={[styles.totalValue, {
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
    borderWidth: 1,
    padding: Spacing.xl,
    gap: 14
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12
  },
  statusBadge: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: Radii.pill
  },
  statusText: {
    fontSize: 12,
    fontWeight: '600'
  },
  payNote: {
    fontSize: 12
  },
  refNumber: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.3
  },
  branchRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10
  },
  branchName: {
    fontSize: 15,
    fontWeight: '600'
  },
  branchSub: {
    fontSize: 13,
    lineHeight: 18
  },
  detailsGrid: {
    gap: 10
  },
  detailRow: {
    gap: 2
  },
  detailLabel: {
    fontSize: 12
  },
  detailValue: {
    fontSize: 14,
    fontWeight: '600'
  },
  detailTz: {
    fontSize: 11
  },
  itemsList: {
    marginTop: 2
  },
  itemRow: {
    borderTopWidth: 1,
    paddingVertical: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 12
  },
  itemName: {
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18
  },
  itemQty: {
    fontSize: 12
  },
  itemTotal: {
    fontSize: 13,
    fontWeight: '700'
  },
  totalRow: {
    borderTopWidth: 1,
    paddingTop: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center'
  },
  totalLabel: {
    fontSize: 14
  },
  totalValue: {
    fontSize: 17,
    fontWeight: '700'
  }
});
