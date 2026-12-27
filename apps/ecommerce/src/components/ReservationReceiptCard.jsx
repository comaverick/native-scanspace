import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Paper, PaperLine } from '@/components/ui/Paper';
import { Radii, Type } from '@/constants/theme';
import { formatPrice, splitName } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { formatPickupTime } from '@/lib/pickupSchedule';
import { isReservationHeld } from '@/store/reservationsStore';

const STATUS = {
  ACTIVE: 'Reserved',
  READY_FOR_PICKUP: 'Ready for pickup',
  COMPLETED: 'Picked up',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired'
};

const sentence = text => text.charAt(0).toUpperCase() + text.slice(1);

/** A reservation as a paper receipt: when and where, its number for the counter, what is in it and what it costs. */
export function ReservationReceiptCard({ reservation, children, style }) {
  const { colors } = useShopTheme();
  const held = isReservationHeld(reservation);
  const status = ['ACTIVE', 'READY_FOR_PICKUP'].includes(reservation.status) && !held ? 'EXPIRED' : reservation.status;
  const [ink, ground] = status === 'READY_FOR_PICKUP' || status === 'COMPLETED' ? [colors.success, colors.successSoft]
    : status === 'ACTIVE' ? [colors.link, colors.accentSoft]
      : status === 'EXPIRED' ? [colors.warning, colors.warningSoft] : [colors.muted, colors.fill];
  const small = [Type.footnote, { color: colors.muted }];

  return <Paper style={style} padding={20}>
      <View style={styles.top}>
        <Text style={[Type.title2, styles.when, { color: held ? colors.ink : colors.muted }]}>{sentence(formatPickupTime(reservation.pickupAt))}</Text>
        <Text style={[Type.footnote, Type.semi, styles.status, { color: ink, backgroundColor: ground }]}>{STATUS[status] || status}</Text>
      </View>
      <Text style={[Type.body, { color: colors.ink }]}>{reservation.branch.name}</Text>
      {reservation.branch.address ? <Text style={small}>{reservation.branch.address}</Text> : null}
      {held ? <Text style={[small, styles.until]}>Held until {formatPickupTime(reservation.expiresAt)}</Text> : null}

      <PaperLine style={styles.line} />
      <View style={styles.pair}>
        <View style={styles.grow}>
          <Text style={small}>Pickup number</Text>
          <Text selectable style={[Type.title3, { color: colors.ink }]}>{reservation.reservationNumber}</Text>
        </View>
        <View style={styles.name}>
          <Text style={small}>Name</Text>
          <Text style={[Type.title3, { color: colors.ink }]} numberOfLines={1}>{reservation.customerName}</Text>
          {reservation.customerPhone ? <Text style={small}>{reservation.customerPhone}</Text> : null}
        </View>
      </View>

      <PaperLine style={styles.line} />
      <View style={styles.items}>
        {reservation.items.map(item => {
          const { title, detail } = splitName(item.name);
          return <View key={item.productId} style={styles.pair}>
              <Text style={[Type.subhead, styles.quantity, { color: colors.muted }]}>{item.quantity} ×</Text>
              <View style={styles.grow}>
                <Text style={[Type.subhead, Type.medium, { color: colors.ink }]}>{title}</Text>
                <Text style={small}>{[detail, `${formatPrice(item.unitPrice)} / ${item.unit || 'unit'}`].filter(Boolean).join(', ')}</Text>
              </View>
              <Text style={[Type.subhead, Type.medium, { color: colors.ink }]}>{formatPrice(item.total)}</Text>
            </View>;
        })}
      </View>

      <PaperLine style={styles.line} />
      <View style={styles.total}>
        <Text style={[Type.body, { color: colors.muted }]}>{status === 'COMPLETED' ? 'Paid at the counter' : held ? 'Pay at the counter' : 'Total'}</Text>
        <Text style={[Type.title1, { color: colors.ink }]}>{formatPrice(reservation.total)}</Text>
      </View>
      {children}
    </Paper>;
}

const styles = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 4 },
  when: { flex: 1 },
  status: { paddingHorizontal: 10, paddingVertical: 5, borderRadius: Radii.pill, overflow: 'hidden' },
  until: { marginTop: 4 },
  line: { marginVertical: 16 },
  pair: { flexDirection: 'row', gap: 12 },
  grow: { flex: 1 },
  name: { flexShrink: 1, maxWidth: '45%', alignItems: 'flex-end' },
  items: { gap: 12 },
  quantity: { minWidth: 24 },
  total: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' }
});
