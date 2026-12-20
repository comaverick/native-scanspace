import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Image, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, Stack } from 'expo-router';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { BrandLogo } from '@/components/BrandLogo';
import { CategoryIcon, getCategoryTint } from '@/components/CategoryIcon';
import { HeaderActions } from '@/components/HeaderActions';
import { ProductVisual } from '@/components/ProductVisual';
import { GroupedSection, ListRow, SectionHeading } from '@/components/ui/Grouped';
import { Icon } from '@/components/ui/Icon';
import { PressableScale } from '@/components/ui/PressableScale';
import { Fonts, Radii, Spacing, Type } from '@/constants/theme';
import { formatPrice, getBranchById, getCatalogForBranch, STORE_PRODUCTS } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { haptics } from '@/lib/haptics';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, isReservationHeld, useReservationsStore } from '@/store/reservationsStore';

const heroImage = require('@/assets/store/multirays-hero.webp');
const scanSpaceImage = require('@/assets/store/scanspace-room-feature.webp');

const POPULAR_IDS = ['prod-drill-18v', 'prod-claw-hammer', 'prod-fastener-kit', 'prod-paint-warm-white-4l'];

const CATEGORY_ORDER = ['Power Tools', 'Hand Tools', 'Paint', 'Flooring', 'Fasteners', 'Electrical', 'Plumbing', 'Hardware', 'Safety'];

function shortPaintName(name) {
  return name.replace(/\s*Interior.*$/i, '').replace(/\s*·.*$/i, '').trim();
}

function shortFloorName(name) {
  return name.replace(/\s*·.*$/i, '').trim();
}

/** Apple HIG Tinted Capsule Button ("+ Add" / "Add to Bag") */
function TintedAddButton({
  disabled,
  added,
  label = 'Add to Bag',
  compact = false,
  onPress
}) {
  const {
    colors
  } = useShopTheme();
  return <Pressable disabled={disabled} onPress={onPress} accessibilityRole="button" accessibilityLabel={disabled ? 'Out of stock' : label} style={({
    pressed
  }) => [styles.addPill, compact && styles.addPillCompact, {
    backgroundColor: disabled ? colors.fill : added ? colors.success : colors.accentSoft,
    opacity: disabled ? 0.5 : pressed ? 0.72 : 1
  }]}>
      <Icon sf={disabled ? 'minus' : added ? 'checkmark' : 'plus'} ion={disabled ? 'remove' : added ? 'checkmark' : 'add'} size={13} weight="bold" color={disabled ? colors.tertiary : added ? '#ffffff' : colors.accent} />
      <Text style={[styles.addPillText, {
      color: disabled ? colors.tertiary : added ? '#ffffff' : colors.accent
    }]} numberOfLines={1}>
        {disabled ? 'Out of Stock' : added ? 'Added' : label}
      </Text>
    </Pressable>;
}

export default function HomeScreen() {
  const {
    colors,
    isDark
  } = useShopTheme();
  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const addItem = useReservationCart(s => s.addItem);
  const reservations = useReservationsStore(s => s.records);

  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const [addedIds, setAddedIds] = useState({});
  const timersRef = useRef({});

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const id of Object.keys(timers)) {
        clearTimeout(timers[id]);
      }
    };
  }, []);

  const selectedBranch = getBranchById(branchId);
  const activePickup = useMemo(() => reservations.find(isReservationHeld) || null, [reservations]);
  const reservedMap = useMemo(() => computeReservedStockMap(reservations), [reservations]);
  const catalog = useMemo(() => getCatalogForBranch(branchId, reservedMap), [branchId, reservedMap]);

  const popularProducts = useMemo(() => {
    const byId = new Map(catalog.map(p => [p._id, p]));
    const picked = POPULAR_IDS.map(id => byId.get(id)).filter(Boolean);
    return picked.length ? picked : catalog.slice(0, 4);
  }, [catalog]);

  const paintProducts = useMemo(() => {
    const seen = new Set();
    return catalog.filter(p => {
      if (p.scanSpace?.materialType !== 'paint' || !p.scanSpace?.color) return false;
      const key = p.scanSpace.color.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [catalog]);

  const flooringProducts = useMemo(() => catalog.filter(p => p.category === 'Flooring'), [catalog]);

  const categories = useMemo(() => {
    const existing = new Set(STORE_PRODUCTS.map(p => p.category || 'Other'));
    const ordered = CATEGORY_ORDER.filter(c => existing.has(c));
    for (const c of existing) {
      if (!ordered.includes(c)) ordered.push(c);
    }
    return ordered;
  }, []);

  function openSearch() {
    haptics.tap();
    router.push({
      pathname: '/products',
      params: {
        focusSearch: String(Date.now())
      }
    });
  }

  function handleAdd(product) {
    if (!product) return;
    haptics.tap();
    addItem({
      id: product._id,
      name: product.name,
      price: product.sellingPrice,
      unit: product.unit
    }, 1, false);
    setAddedIds(prev => ({
      ...prev,
      [product._id]: true
    }));
    if (timersRef.current[product._id]) {
      clearTimeout(timersRef.current[product._id]);
    }
    timersRef.current[product._id] = setTimeout(() => {
      setAddedIds(prev => {
        const next = {
          ...prev
        };
        delete next[product._id];
        return next;
      });
    }, 1100);
  }

  return <>
      {Platform.OS !== 'web' ? <Stack.Title large>Multirays</Stack.Title> : null}
      <HeaderActions webLeft={<BrandLogo width={108} />} />

      <ScrollView style={[styles.screen, {
      backgroundColor: colors.background
    }]} contentInsetAdjustmentBehavior="automatic" contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* iOS UISearchBar + Store Pickup Selector */}
        <View style={styles.topControls}>
          <PressableScale onPress={openSearch} scaleTo={0.99} accessibilityRole="search" accessibilityLabel="Search drills, paint, tiles, tools" style={[styles.iosSearchBar, {
          backgroundColor: colors.fill
        }]}>
            <Icon sf="magnifyingglass" ion="search" size={16} weight="medium" color={colors.tertiary} />
            <Text style={[Type.callout, {
            color: colors.tertiary,
            flex: 1
          }]} numberOfLines={1}>
              Search drills, paint, tiles, tools
            </Text>
          </PressableScale>

          <PressableScale haptic scaleTo={0.99} onPress={() => setBranchModalOpen(true)} style={[styles.branchCard, {
          backgroundColor: colors.surface
        }]}>
            <View style={[styles.branchIconBadge, {
            backgroundColor: colors.accentSoft
          }]}>
              <Icon sf="mappin.and.ellipse" ion="location" size={14} weight="semibold" color={colors.accent} />
            </View>
            <View style={styles.branchCopy}>
              <Text style={[Type.caption, {
              color: colors.muted
            }]}>Pickup Store</Text>
              <Text style={[Type.subhead, styles.branchName, {
              color: colors.ink
            }]} numberOfLines={1}>
                {selectedBranch ? selectedBranch.name : 'Choose a Branch'}
              </Text>
            </View>
            <View style={styles.branchTrailing}>
              <Text style={[Type.footnote, styles.changeLabel, {
              color: colors.accent
            }]}>Change</Text>
              <Icon sf="chevron.right" ion="chevron-forward" size={12} weight="semibold" color={colors.tertiary} />
            </View>
          </PressableScale>
        </View>

        {/* Active Pickup Banner (shown only when user has an active hold) */}
        {activePickup ? <PressableScale haptic scaleTo={0.99} onPress={() => router.push('/reservations')} style={[styles.activePickup, {
        backgroundColor: colors.surface
      }]}>
            <View style={[styles.activeIconBadge, {
          backgroundColor: colors.successSoft
        }]}>
              <Icon sf="bag.fill.badge.checkmark" ion="checkmark-circle" size={16} color={colors.success} />
            </View>
            <View style={styles.activePickupCopy}>
              <Text style={[Type.subhead, {
            color: colors.ink,
            fontFamily: Fonts.sansSemi,
            fontWeight: '600'
          }]} numberOfLines={1}>
                Pickup Ready · {activePickup.reservationNumber}
              </Text>
              <Text style={[Type.caption, {
            color: colors.muted
          }]} numberOfLines={1}>
                {activePickup.branch.name} · Tap for receipt
              </Text>
            </View>
            <Icon sf="chevron.right" ion="chevron-forward" size={13} weight="semibold" color={colors.tertiary} />
          </PressableScale> : null}

        {/* iOS Category Squircle Tiles with Tinted SF Symbol Badges */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categoryScroll} style={styles.bleedHorizontal}>
          {categories.map(category => {
          const tint = getCategoryTint(category, isDark);
          return <PressableScale key={category} haptic scaleTo={0.96} onPress={() => router.push({
            pathname: '/products',
            params: {
              category
            }
          })} style={styles.catTile}>
                <View style={[styles.catSquircle, {
              backgroundColor: colors.surface
            }]}>
                  <View style={[styles.catTintBubble, {
                backgroundColor: tint.background
              }]}>
                    <CategoryIcon category={category} size={20} color={tint.color} />
                  </View>
                </View>
                <Text style={[Type.caption, styles.catLabel, {
              color: colors.ink
            }]} numberOfLines={1}>
                  {category}
                </Text>
              </PressableScale>;
        })}
        </ScrollView>

        {/* Compact Apple-Store-Style Promo Card */}
        <PressableScale haptic scaleTo={0.99} onPress={() => router.push('/products')} style={styles.promoBanner}>
          <View style={styles.promoCopy}>
            <Text style={styles.promoTag}>Same-Day Pickup</Text>
            <Text style={styles.promoTitle}>
              Reserve online,{'\n'}pay in store
            </Text>
            <Text style={styles.promoSub}>Free 2-hour branch holds</Text>
            <View style={styles.promoCapsule}>
              <Text style={styles.promoBtnText}>Shop All</Text>
              <Icon sf="chevron.right" ion="chevron-forward" size={11} weight="bold" color="#1C1C1E" />
            </View>
          </View>

          <View style={styles.promoMedia}>
            <Image source={heroImage} resizeMode="cover" style={styles.promoImage} accessibilityLabel="Hardware tools, paint tin and flooring samples" />
          </View>
        </PressableScale>

        {/* Popular Products — 2-Column iOS Card Grid */}
        <View style={styles.section}>
          <SectionHeading title="Popular Products" actionLabel="See All" onAction={() => {
          haptics.tap();
          router.push('/products');
        }} />

          <View style={styles.productGrid}>
            {popularProducts.map(product => {
            const outOfStock = Boolean(branchId && product.availableQuantity === 0);
            const stockLabel = !branchId ? 'Select branch' : outOfStock ? 'Out of stock' : `${product.availableQuantity} in stock`;
            return <View key={product._id} style={[styles.productCard, {
              backgroundColor: colors.surface
            }]}>
                  <Pressable onPress={() => {
                haptics.tap();
                router.push(`/product/${product._id}`);
              }} style={styles.productStage}>
                    <ProductVisual product={product} size={52} />
                  </Pressable>

                  <View style={styles.productBody}>
                    <Pressable onPress={() => {
                  haptics.tap();
                  router.push(`/product/${product._id}`);
                }} style={styles.productInfo}>
                      <Text style={[styles.productTitle, {
                    color: colors.ink
                  }]} numberOfLines={2}>
                        {product.name}
                      </Text>

                      <View style={styles.stockRow}>
                        <View style={[styles.stockDot, {
                      backgroundColor: !branchId ? colors.tertiary : outOfStock ? colors.danger : colors.success
                    }]} />
                        <Text style={[styles.stockText, Type.tabular, {
                      color: outOfStock ? colors.danger : colors.muted
                    }]} numberOfLines={1}>
                          {stockLabel}
                        </Text>
                      </View>

                      <View style={styles.priceRow}>
                        <Text style={[styles.productPrice, Type.tabular, {
                      color: colors.ink
                    }]}>
                          {formatPrice(product.sellingPrice)}
                        </Text>
                        <Text style={[styles.unitText, {
                      color: colors.tertiary
                    }]}>/ {product.unit}</Text>
                      </View>
                    </Pressable>

                    <TintedAddButton disabled={outOfStock} added={Boolean(addedIds[product._id])} onPress={() => handleAdd(product)} />
                  </View>
                </View>;
          })}
          </View>
        </View>

        {/* Paint & Wall Colors Shelf */}
        {paintProducts.length > 0 ? <View style={styles.section}>
            <SectionHeading title="Paint & Wall Colors" subtitle="Preview these finishes in ScanSpace 3D" actionLabel="See All" onAction={() => {
          haptics.tap();
          router.push({
            pathname: '/products',
            params: {
              category: 'Paint'
            }
          });
        }} />

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.shelfScroll} style={styles.bleedHorizontal}>
              {paintProducts.map(paint => {
            const outOfStock = Boolean(branchId && paint.availableQuantity === 0);
            return <View key={paint._id} style={[styles.shelfCard, {
              backgroundColor: colors.surface
            }]}>
                    <Pressable onPress={() => {
                haptics.tap();
                router.push(`/product/${paint._id}`);
              }} style={[styles.paintTop, {
                backgroundColor: paint.scanSpace.color
              }]}>
                      <View style={styles.sizePill}>
                        <Text style={[styles.sizePillText, Type.tabular]}>
                          {paint.scanSpace.packageVolume} L
                        </Text>
                      </View>
                    </Pressable>

                    <View style={styles.shelfBody}>
                      <Pressable onPress={() => {
                  haptics.tap();
                  router.push(`/product/${paint._id}`);
                }} style={styles.shelfInfo}>
                        <Text style={[styles.shelfTitle, {
                    color: colors.ink
                  }]} numberOfLines={1}>
                          {shortPaintName(paint.name)}
                        </Text>
                        <Text style={[Type.caption, {
                    color: colors.muted
                  }]} numberOfLines={1}>
                          {paint.scanSpace.paintFinish || 'Matte'} finish
                        </Text>
                        <Text style={[styles.shelfPrice, Type.tabular, {
                    color: colors.ink
                  }]}>
                          {formatPrice(paint.sellingPrice)}
                        </Text>
                      </Pressable>

                      <TintedAddButton compact label="Add" disabled={outOfStock} added={Boolean(addedIds[paint._id])} onPress={() => handleAdd(paint)} />
                    </View>
                  </View>;
          })}
            </ScrollView>
          </View> : null}

        {/* Flooring & Tiles Shelf */}
        {flooringProducts.length > 0 ? <View style={styles.section}>
            <SectionHeading title="Flooring & Tiles" actionLabel="See All" onAction={() => {
          haptics.tap();
          router.push({
            pathname: '/products',
            params: {
              category: 'Flooring'
            }
          });
        }} />

            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.shelfScroll} style={styles.bleedHorizontal}>
              {flooringProducts.map(floor => {
            const outOfStock = Boolean(branchId && floor.availableQuantity === 0);
            return <View key={floor._id} style={[styles.shelfCard, {
              backgroundColor: colors.surface
            }]}>
                    <Pressable onPress={() => {
                haptics.tap();
                router.push(`/product/${floor._id}`);
              }} style={styles.floorTop}>
                      <ProductVisual product={floor} size={44} />
                    </Pressable>

                    <View style={styles.shelfBody}>
                      <Pressable onPress={() => {
                  haptics.tap();
                  router.push(`/product/${floor._id}`);
                }} style={styles.shelfInfo}>
                        <Text style={[styles.floorTitle, {
                    color: colors.ink
                  }]} numberOfLines={2}>
                          {shortFloorName(floor.name)}
                        </Text>
                        <View style={styles.priceRow}>
                          <Text style={[styles.shelfPrice, Type.tabular, {
                      color: colors.ink
                    }]}>
                            {formatPrice(floor.sellingPrice)}
                          </Text>
                          <Text style={[styles.unitText, {
                      color: colors.tertiary
                    }]}>/ {floor.unit}</Text>
                        </View>
                      </Pressable>

                      <TintedAddButton compact label="Add" disabled={outOfStock} added={Boolean(addedIds[floor._id])} onPress={() => handleAdd(floor)} />
                    </View>
                  </View>;
          })}
            </ScrollView>
          </View> : null}

        {/* ScanSpace 3D — iOS Feature Card */}
        <PressableScale haptic scaleTo={0.99} onPress={() => router.push('/scanspace')} style={[styles.scanCard, {
        backgroundColor: colors.surface
      }]}>
          <View style={styles.scanCopy}>
            <View style={[styles.scanBadge, {
            backgroundColor: colors.accentSoft
          }]}>
              <Icon sf="viewfinder" ion="scan" size={12} weight="semibold" color={colors.accent} />
              <Text style={[styles.scanBadgeText, {
              color: colors.accent
            }]}>ScanSpace 3D</Text>
            </View>
            <Text style={[Type.title3, {
            color: colors.ink
          }]}>
              Preview paints & floors in your room
            </Text>
            <Text style={[Type.footnote, {
            color: colors.muted
          }]}>
              Use your iPhone camera to test finishes at real scale
            </Text>
            <View style={[styles.scanCapsule, {
            backgroundColor: colors.accent
          }]}>
              <Text style={[styles.scanBtnText, {
              color: colors.onAccent
            }]}>Open ScanSpace</Text>
            </View>
          </View>

          <Image source={scanSpaceImage} resizeMode="cover" style={styles.scanThumb} accessibilityLabel="Living room preview with oak flooring and matte paint" />
        </PressableScale>

        {/* Native iOS Inset Grouped Card — How Branch Pickup Works */}
        <GroupedSection header="How Branch Pickup Works">
          <ListRow sf="bag.badge.plus" icon="bag-add-outline" iconColor={colors.accent} title="Add items to bag" subtitle="Check live stock at your chosen branch" />
          <ListRow sf="clock.fill" icon="time-outline" iconColor={colors.accent} title="Pick a pickup time" subtitle="Free 2-hour hold with no account required" />
          <ListRow sf="storefront.fill" icon="storefront-outline" iconColor={colors.accent} title="Pay at the counter" subtitle="Inspect your order directly in store" />
        </GroupedSection>

        {/* Subtle Brand Sign-Off */}
        <View style={styles.signOff}>
          <BrandLogo width={96} />
          <Text style={[Type.caption, {
          color: colors.tertiary
        }]}>
            © {new Date().getFullYear()} Multirays
          </Text>
        </View>
      </ScrollView>

      <BranchPickerModal visible={branchModalOpen} selectedBranchId={branchId} onSelect={setBranchId} onClose={() => setBranchModalOpen(false)} />
    </>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  content: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.sm,
    paddingBottom: 40,
    gap: Spacing.xl
  },
  topControls: {
    gap: Spacing.sm
  },
  iosSearchBar: {
    height: 38,
    paddingHorizontal: Spacing.md,
    borderRadius: 12,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm
  },
  branchCard: {
    paddingHorizontal: Spacing.md,
    paddingVertical: 10,
    borderRadius: 14,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm
  },
  branchIconBadge: {
    width: 30,
    height: 30,
    borderRadius: 8,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center'
  },
  branchCopy: {
    flex: 1,
    gap: 1
  },
  branchName: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600'
  },
  branchTrailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4
  },
  changeLabel: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500'
  },
  activePickup: {
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.md,
    borderRadius: 14,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm
  },
  activeIconBadge: {
    width: 32,
    height: 32,
    borderRadius: 8,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center'
  },
  activePickupCopy: {
    flex: 1,
    gap: 2
  },
  bleedHorizontal: {
    marginHorizontal: -Spacing.lg
  },
  categoryScroll: {
    paddingHorizontal: Spacing.lg,
    gap: 10
  },
  catTile: {
    width: 76,
    alignItems: 'center',
    gap: 6
  },
  catSquircle: {
    width: 58,
    height: 58,
    borderRadius: 16,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center'
  },
  catTintBubble: {
    width: 38,
    height: 38,
    borderRadius: 11,
    borderCurve: 'continuous',
    alignItems: 'center',
    justifyContent: 'center'
  },
  catLabel: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500',
    textAlign: 'center'
  },
  promoBanner: {
    height: 152,
    borderRadius: 18,
    borderCurve: 'continuous',
    overflow: 'hidden',
    backgroundColor: '#1C1C1E',
    flexDirection: 'row'
  },
  promoCopy: {
    flex: 1.15,
    padding: Spacing.lg,
    justifyContent: 'space-between'
  },
  promoTag: {
    color: '#FF8A4C',
    fontFamily: Fonts.sansSemi,
    fontWeight: '600',
    fontSize: 12,
    lineHeight: 16
  },
  promoTitle: {
    color: '#FFFFFF',
    fontFamily: Fonts.sansBold,
    fontWeight: '700',
    fontSize: 17,
    lineHeight: 22,
    letterSpacing: -0.25
  },
  promoSub: {
    color: 'rgba(255, 255, 255, 0.72)',
    fontFamily: Fonts.sans,
    fontSize: 12,
    lineHeight: 16
  },
  promoCapsule: {
    alignSelf: 'flex-start',
    height: 30,
    paddingHorizontal: 14,
    borderRadius: Radii.pill,
    backgroundColor: '#FFFFFF',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 4
  },
  promoBtnText: {
    color: '#1C1C1E',
    fontFamily: Fonts.sansSemi,
    fontWeight: '600',
    fontSize: 12
  },
  promoMedia: {
    flex: 0.9,
    height: '100%'
  },
  promoImage: {
    width: '100%',
    height: '100%'
  },
  section: {
    gap: Spacing.md
  },
  productGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: Spacing.md
  },
  productCard: {
    width: '48.2%',
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    overflow: 'hidden'
  },
  productStage: {
    width: '100%',
    aspectRatio: 1,
    overflow: 'hidden'
  },
  productBody: {
    padding: Spacing.md,
    gap: Spacing.sm,
    flex: 1,
    justifyContent: 'space-between'
  },
  productInfo: {
    gap: 4
  },
  productTitle: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500',
    fontSize: 13,
    lineHeight: 18,
    minHeight: 36
  },
  stockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5
  },
  stockDot: {
    width: 6,
    height: 6,
    borderRadius: Radii.pill
  },
  stockText: {
    fontFamily: Fonts.sansMedium,
    fontWeight: '500',
    fontSize: 11,
    lineHeight: 14
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 4,
    marginTop: 2
  },
  productPrice: {
    fontFamily: Fonts.sansBold,
    fontWeight: '700',
    fontSize: 15,
    lineHeight: 20
  },
  unitText: {
    fontFamily: Fonts.sans,
    fontSize: 11,
    lineHeight: 14
  },
  addPill: {
    height: 32,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: Spacing.md
  },
  addPillCompact: {
    height: 30
  },
  addPillText: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600',
    fontSize: 12,
    lineHeight: 16
  },
  shelfScroll: {
    paddingHorizontal: Spacing.lg,
    gap: Spacing.md
  },
  shelfCard: {
    width: 152,
    borderRadius: Radii.card,
    borderCurve: 'continuous',
    overflow: 'hidden'
  },
  paintTop: {
    width: '100%',
    height: 88,
    position: 'relative'
  },
  sizePill: {
    position: 'absolute',
    left: 8,
    bottom: 8,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: Radii.pill,
    backgroundColor: 'rgba(28, 28, 30, 0.72)'
  },
  sizePillText: {
    color: '#FFFFFF',
    fontFamily: Fonts.sansSemi,
    fontWeight: '600',
    fontSize: 11,
    lineHeight: 14
  },
  floorTop: {
    width: '100%',
    height: 92,
    overflow: 'hidden'
  },
  shelfBody: {
    padding: Spacing.md,
    gap: Spacing.sm
  },
  shelfInfo: {
    gap: 3
  },
  shelfTitle: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600',
    fontSize: 14,
    lineHeight: 19
  },
  floorTitle: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600',
    fontSize: 13,
    lineHeight: 18,
    minHeight: 36
  },
  shelfPrice: {
    fontFamily: Fonts.sansBold,
    fontWeight: '700',
    fontSize: 15,
    lineHeight: 20,
    marginTop: 2
  },
  scanCard: {
    padding: Spacing.lg,
    borderRadius: 18,
    borderCurve: 'continuous',
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.md
  },
  scanCopy: {
    flex: 1,
    gap: 6
  },
  scanBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5
  },
  scanBadgeText: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600',
    fontSize: 11,
    lineHeight: 14
  },
  scanCapsule: {
    alignSelf: 'flex-start',
    marginTop: 4,
    height: 34,
    paddingHorizontal: 14,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  scanBtnText: {
    fontFamily: Fonts.sansSemi,
    fontWeight: '600',
    fontSize: 13
  },
  scanThumb: {
    width: 92,
    height: 112,
    borderRadius: 14,
    borderCurve: 'continuous'
  },
  signOff: {
    paddingTop: Spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    opacity: 0.8
  }
});
