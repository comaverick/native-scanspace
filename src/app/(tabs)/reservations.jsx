import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AppHeader } from '@/components/AppHeader';
import { ReservationReceiptCard } from '@/components/ReservationReceiptCard';
import { Radii, Spacing } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { isReservationHeld, useReservationsStore } from '@/store/reservationsStore';

export default function ReservationsScreen() {
  const {
    colors
  } = useShopTheme();
  const records = useReservationsStore(s => s.records);
  const cancelReservation = useReservationsStore(s => s.cancelReservation);
  const [confirmCancelId, setConfirmCancelId] = useState(null);
  const [message, setMessage] = useState('');
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick(v => v + 1), 30000);
    return () => clearInterval(timer);
  }, []);
  function handleConfirmCancel(id) {
    const updated = cancelReservation(id);
    setConfirmCancelId(null);
    if (updated?.status === 'CANCELLED') {
      setMessage('Reservation cancelled. The stock has been released.');
    } else {
      setMessage('This reservation is no longer active.');
    }
  }
  return <View style={[styles.screen, {
    backgroundColor: colors.background
  }]}>
      <AppHeader title="Your reservations" showBrand={false} />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.heading}>
          <Text style={[styles.title, {
          color: colors.ink
        }]}>
            Your reservations
          </Text>
          <Text style={[styles.subtitle, {
          color: colors.muted
        }]}>
            Show your reference at the branch. Collect and pay before your hold
            expires.
          </Text>
        </View>

        {Boolean(message) && <View style={[styles.feedbackBanner, {
        backgroundColor: colors.successSoft,
        borderColor: colors.success
      }]}>
            <Text style={[styles.feedbackText, {
          color: colors.success
        }]}>
              {message}
            </Text>
            <Pressable onPress={() => setMessage('')} hitSlop={8}>
              <Ionicons name="close" size={16} color={colors.success} />
            </Pressable>
          </View>}

        {records.length > 0 ? <View style={styles.list}>
            {records.map(record => {
          const held = isReservationHeld(record);
          const askingCancel = confirmCancelId === record.id;
          return <ReservationReceiptCard key={record.id} reservation={record}>
                  {held && <View style={styles.actionsWrap}>
                      {askingCancel ? <View style={[styles.confirmBox, {
                backgroundColor: colors.surface
              }]}>
                          <Text style={[styles.confirmPrompt, {
                  color: colors.ink
                }]}>
                            Cancel this reservation and release all its items?
                          </Text>
                          <View style={styles.confirmRow}>
                            <Pressable onPress={() => setConfirmCancelId(null)} style={[styles.smallBtn, {
                    borderColor: colors.line
                  }]}>
                              <Text style={[styles.smallBtnText, {
                      color: colors.ink
                    }]}>
                                Keep reservation
                              </Text>
                            </Pressable>
                            <Pressable onPress={() => handleConfirmCancel(record.id)} style={[styles.smallBtn, {
                    borderColor: colors.danger,
                    backgroundColor: colors.dangerSoft
                  }]}>
                              <Text style={[styles.smallBtnText, {
                      color: colors.danger
                    }]}>
                                Confirm cancel
                              </Text>
                            </Pressable>
                          </View>
                        </View> : <Pressable onPress={() => {
                setMessage('');
                setConfirmCancelId(record.id);
              }} style={styles.cancelLink}>
                          <Text style={[styles.cancelLinkText, {
                  color: colors.danger
                }]}>
                            Cancel reservation
                          </Text>
                        </Pressable>}
                    </View>}
                </ReservationReceiptCard>;
        })}
          </View> : <View style={[styles.emptyCard, {
        backgroundColor: colors.surface
      }]}>
            <Ionicons name="bag-handle-outline" size={38} color={colors.muted} />
            <Text style={[styles.emptyTitle, {
          color: colors.ink
        }]}>
              No reservations yet
            </Text>
            <Text style={[styles.emptyDesc, {
          color: colors.muted
        }]}>
              Choose your supplies and reserve available stock from your cart.
            </Text>
            <Pressable onPress={() => router.push('/(tabs)/products')} style={[styles.primaryBtn, {
          backgroundColor: colors.accent
        }]}>
              <Text style={[styles.primaryBtnText, {
            color: colors.onAccent
          }]}>
                Browse products
              </Text>
            </Pressable>
          </View>}

        <Text style={[styles.note, {
        color: colors.muted
      }]}>
          Scheduled holds expire two hours after your chosen pickup time. Final
          prices are checked at pickup.
        </Text>
      </ScrollView>
    </View>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  content: {
    padding: Spacing.lg,
    paddingBottom: 44,
    gap: 18
  },
  heading: {
    gap: 6
  },
  title: {
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.8
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20
  },
  feedbackBanner: {
    padding: 14,
    borderRadius: Radii.field,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10
  },
  feedbackText: {
    fontSize: 13,
    fontWeight: '500',
    flex: 1
  },
  list: {
    gap: 16
  },
  actionsWrap: {
    marginTop: 4
  },
  cancelLink: {
    minHeight: 38,
    justifyContent: 'center',
    alignSelf: 'flex-start'
  },
  cancelLinkText: {
    fontSize: 13,
    fontWeight: '600'
  },
  confirmBox: {
    padding: 14,
    borderRadius: Radii.field,
    gap: 10
  },
  confirmPrompt: {
    fontSize: 13,
    lineHeight: 19
  },
  confirmRow: {
    flexDirection: 'row',
    gap: 10
  },
  smallBtn: {
    flex: 1,
    minHeight: 40,
    borderRadius: Radii.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 10
  },
  smallBtnText: {
    fontSize: 12,
    fontWeight: '600'
  },
  emptyCard: {
    padding: Spacing.xxl,
    borderRadius: Radii.card,
    alignItems: 'center',
    gap: 10
  },
  emptyTitle: {
    fontSize: 20,
    fontWeight: '700'
  },
  emptyDesc: {
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 20,
    marginBottom: 8
  },
  primaryBtn: {
    minHeight: 46,
    paddingHorizontal: 22,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '600'
  },
  note: {
    fontSize: 12,
    lineHeight: 18
  }
});
