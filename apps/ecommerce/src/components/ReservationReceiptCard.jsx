import React from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import { Paper, PaperLine } from '@/components/ui/Paper';
import { Type } from '@/constants/theme';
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

/** A reservation: its number large for the counter, when and where, what is in it and what it costs. */
export function ReservationReceiptCard({ reservation, children, style }) {
  const { colors } = useShopTheme();
  const held = isReservationHeld(reservation);
  const status = ['ACTIVE', 'READY_FOR_PICKUP'].includes(reservation.status) && !held ? 'EXPIRED' : reservation.status;
  const ink = status === 'READY_FOR_PICKUP' || status === 'COMPLETED' ? colors.success : status === 'ACTIVE' ? colors.link : status === 'EXPIRED' ? colors.warning : colors.muted;
  const small = [Type.footnote, { color: colors.muted }];

  return <Paper style={style} padding={20}>
      <View style={styles.top}>
        <Text style={[small, styles.grow]}>Pickup number</Text>
        <Text style={[Type.footnote, Type.semi, { color: ink }]}>{STATUS[status] || status}</Text>
      </View>
      <Text selectable maxFontSizeMultiplier={1.2} adjustsFontSizeToFit numberOfLines={Platform.OS === 'web' ? undefined : 1} style={[Type.title1, { color: held ? colors.ink : colors.muted }]}>{reservation.reservationNumber}</Text>
      <Text style={[Type.body, { color: colors.ink }]}>{reservation.customerName}{reservation.customerPhone ? <Text style={{ color: colors.muted }}>, {reservation.customerPhone}</Text> : null}</Text>

      <PaperLine style={styles.line} />
      <Text style={[Type.headline, { color: held ? colors.ink : colors.muted }]}>{sentence(formatPickupTime(reservation.pickupAt))}</Text>
      <Text style={[Type.body, { color: colors.ink }]}>{reservation.branch.name}</Text>
      {reservation.branch.address ? <Text style={small}>{reservation.branch.address}</Text> : null}
      {held ? <Text style={[small, styles.until]}>Held until {formatPickupTime(reservation.expiresAt)}</Text> : null}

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
  top: { flexDirection: 'row', gap: 12, marginBottom: 4 },
  until: { marginTop: 4 },
  line: { marginVertical: 16 },
  pair: { flexDirection: 'row', gap: 12 },
  grow: { flex: 1 },
  items: { gap: 12 },
  quantity: { minWidth: 24 },
  total: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' }
});
