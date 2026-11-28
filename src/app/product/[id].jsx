import React, { useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BranchPickerModal } from '@/components/BranchPickerModal';
import { ProductVisual } from '@/components/ProductVisual';
import { Radii, Spacing } from '@/constants/theme';
import { formatPrice, getBranchById, getCatalogForBranch, getProductById } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { useReservationCart } from '@/store/cartStore';
import { computeReservedStockMap, useReservationsStore } from '@/store/reservationsStore';

export default function ProductDetailsScreen() {
  const {
    id
  } = useLocalSearchParams();
  const insets = useSafeAreaInsets();
  const {
    colors
  } = useShopTheme();
  const branchId = useReservationCart(s => s.branchId);
  const setBranchId = useReservationCart(s => s.setBranchId);
  const addItem = useReservationCart(s => s.addItem);
  const showCart = useReservationCart(s => s.show);
  const draft = useReservationCart(s => s.draft);
  const reservations = useReservationsStore(s => s.records);
  const [quantity, setQuantity] = useState(1);
  const [addedFeedback, setAddedFeedback] = useState(false);
  const [branchModalOpen, setBranchModalOpen] = useState(false);
  const reservedMap = useMemo(() => computeReservedStockMap(reservations), [reservations]);
  const product = useMemo(() => id ? getProductById(id, branchId, reservedMap) : undefined, [id, branchId, reservedMap]);
  const relatedProducts = useMemo(() => {
    if (!product) return [];
    const all = getCatalogForBranch(branchId, reservedMap).filter(p => p._id !== product._id);
    const sameCategory = all.filter(p => p.category === product.category);
    return (sameCategory.length ? sameCategory : all).slice(0, 4);
  }, [product, branchId, reservedMap]);
  const selectedBranch = getBranchById(branchId);
  const isOutOfStock = Boolean(branchId && product?.availableQuantity === 0);
  const maxQty = branchId && product?.availableQuantity && product.availableQuantity > 0 ? product.availableQuantity : 99;
  const cartCount = draft?.items?.reduce((sum, item) => sum + Number(item.quantity || 0), 0) || 0;
  function adjustQty(delta) {
    setQuantity(prev => Math.max(1, Math.min(maxQty, prev + delta)));
  }
  function handleAddToCart() {
    if (!product || isOutOfStock) return;
    if (Platform.OS !== 'web') {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    }
    addItem({
      id: product._id,
      name: product.name,
      price: product.sellingPrice,
      unit: product.unit
    }, quantity, false);
    setAddedFeedback(true);
    setTimeout(() => setAddedFeedback(false), 2200);
  }
  if (!product) {
    return <View style={[styles.notFound, {
      backgroundColor: colors.background,
      paddingTop: insets.top + 24
    }]}>
        <Ionicons name="search-outline" size={40} color={colors.muted} />
        <Text style={[styles.notFoundTitle, {
        color: colors.ink
      }]}>
          Product not found
        </Text>
        <Text style={[styles.notFoundText, {
        color: colors.muted
      }]}>
          This item is unavailable or no longer listed in the store catalog.
        </Text>
        <Pressable onPress={() => router.back()} style={[styles.primaryBtn, {
        backgroundColor: colors.accent
      }]}>
          <Ionicons name="arrow-back" size={18} color={colors.onAccent} />
          <Text style={[styles.primaryBtnText, {
          color: colors.onAccent
        }]}>
            Back to catalog
          </Text>
        </Pressable>
      </View>;
  }
  return <View style={[styles.screen, {
    backgroundColor: colors.background
  }]}>
      {/* Top Bar */}
      <View style={[styles.topBar, {
      paddingTop: Math.max(insets.top, 8),
      backgroundColor: colors.glass,
      borderBottomColor: colors.line
    }]}>
        <Pressable onPress={() => router.back()} accessibilityLabel="Back" style={[styles.roundBtn, {
        backgroundColor: colors.surface
      }]}>
          <Ionicons name="arrow-back" size={20} color={colors.ink} />
        </Pressable>
        <Text style={[styles.topTitle, {
        color: colors.ink
      }]} numberOfLines={1}>
          {product.category}
        </Text>
        <Pressable onPress={showCart} accessibilityLabel="Open cart" style={[styles.roundBtn, {
        backgroundColor: colors.surface
      }]}>
          <Ionicons name="cart-outline" size={20} color={colors.ink} />
          {cartCount > 0 && <View style={[styles.badge, {
          backgroundColor: colors.accent
        }]}>
              <Text style={[styles.badgeText, {
            color: colors.onAccent
          }]}>
                {cartCount}
              </Text>
            </View>}
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {/* Visual Stage */}
        <View style={[styles.stage, {
        backgroundColor: colors.surface
      }]}>
          <ProductVisual product={product} size={96} />
        </View>

        {/* Meta & Title */}
        <View style={styles.headerMeta}>
          <View style={styles.metaRow}>
            {product.brand ? <View style={[styles.brandTag, {
            backgroundColor: colors.surface
          }]}>
                <Text style={[styles.brandTagText, {
              color: colors.ink
            }]}>
                  {product.brand}
                </Text>
              </View> : null}
            <Text style={[styles.skuText, {
            color: colors.muted
          }]}>
              SKU: {product.sku}
            </Text>
          </View>
          <Text style={[styles.title, {
          color: colors.ink
        }]}>{product.name}</Text>
        </View>

        {/* Price Box */}
        <View style={[styles.priceBox, {
        backgroundColor: colors.surface
      }]}>
          <View style={styles.priceRow}>
            <Text style={[styles.price, {
            color: colors.ink
          }]}>
              {formatPrice(product.sellingPrice)}
            </Text>
            <Text style={[styles.unit, {
            color: colors.muted
          }]}>
              / {product.unit}
            </Text>
          </View>
          <Text style={[styles.priceNote, {
          color: colors.muted
        }]}>
            Reserve online and pay at your chosen branch. Final prices are checked at
            pickup.
          </Text>
        </View>

        {/* Branch Stock Checker */}
        <View style={[styles.stockCard, {
        backgroundColor: colors.surface,
        borderColor: colors.line
      }]}>
          <View style={styles.stockLabelRow}>
            <Ionicons name="location-outline" size={18} color={colors.accent} />
            <Text style={[styles.stockTitle, {
            color: colors.ink
          }]}>
              Branch Stock &amp; Pickup
            </Text>
          </View>

          <Pressable onPress={() => setBranchModalOpen(true)} style={[styles.branchSelectBtn, {
          backgroundColor: colors.background,
          borderColor: colors.line
        }]}>
            <Text style={[styles.branchSelectText, {
            color: colors.ink
          }]}>
              {selectedBranch ? `${selectedBranch.name} (${selectedBranch.code})` : 'Select a branch to check stock'}
            </Text>
            <Ionicons name="chevron-down" size={18} color={colors.muted} />
          </Pressable>

          <View style={[styles.statusPill, {
          backgroundColor: !branchId ? colors.background : isOutOfStock ? colors.dangerSoft : colors.successSoft
        }]}>
            <View style={[styles.statusDot, {
            backgroundColor: !branchId ? colors.muted : isOutOfStock ? colors.danger : colors.success
          }]} />
            <View style={{
            flex: 1,
            gap: 2
          }}>
              <Text style={[styles.statusHeading, {
              color: !branchId ? colors.ink : isOutOfStock ? colors.danger : colors.success
            }]}>
                {!branchId ? 'Choose a branch to see pickup availability' : isOutOfStock ? `Out of stock at ${selectedBranch?.name || 'this branch'}` : `In stock: ${product.availableQuantity} available at ${selectedBranch?.name || 'this branch'}`}
              </Text>
              <Text style={[styles.statusSub, {
              color: colors.muted
            }]}>
                {!branchId ? 'Stock counts update dynamically when you choose a pickup branch.' : isOutOfStock ? 'Check back soon or choose a different branch location.' : 'Reserve in your cart. Your branch will prepare the items for pickup.'}
              </Text>
            </View>
          </View>
        </View>

        {/* Quantity & Add to Cart */}
        <View style={styles.actionsBlock}>
          <View style={styles.qtyRow}>
            <View style={[styles.qtyControl, {
            borderColor: colors.line,
            backgroundColor: colors.background
          }]}>
              <Pressable onPress={() => adjustQty(-1)} disabled={quantity <= 1 || isOutOfStock} accessibilityLabel="Decrease quantity" style={styles.qtyBtn}>
                <Ionicons name="remove" size={18} color={quantity <= 1 || isOutOfStock ? colors.muted : colors.ink} />
              </Pressable>
              <Text style={[styles.qtyValue, {
              color: colors.ink
            }]}>
                {quantity}
              </Text>
              <Pressable onPress={() => adjustQty(1)} disabled={isOutOfStock || quantity >= maxQty} accessibilityLabel="Increase quantity" style={styles.qtyBtn}>
                <Ionicons name="add" size={18} color={isOutOfStock || quantity >= maxQty ? colors.muted : colors.ink} />
              </Pressable>
            </View>

            <Pressable disabled={isOutOfStock} onPress={handleAddToCart} style={({
            pressed
          }) => [styles.addPrimaryBtn, {
            backgroundColor: isOutOfStock ? colors.surface : addedFeedback ? colors.success : colors.accent
          }, pressed && !isOutOfStock && {
            opacity: 0.9
          }]}>
              <Ionicons name={addedFeedback ? 'checkmark' : 'cart-outline'} size={19} color={isOutOfStock ? colors.muted : colors.onAccent} />
              <Text style={[styles.addPrimaryText, {
              color: isOutOfStock ? colors.muted : colors.onAccent
            }]}>
                {addedFeedback ? 'Added to cart' : isOutOfStock ? 'Out of stock' : `Add ${quantity > 1 ? `${quantity} ` : ''}to cart`}
              </Text>
            </Pressable>
          </View>

          <Pressable onPress={showCart} style={[styles.viewCartBtn, {
          borderColor: colors.line
        }]}>
            <Text style={[styles.viewCartText, {
            color: colors.ink
          }]}>
              View reservation cart
            </Text>
          </Pressable>
        </View>

        {/* ScanSpace Teaser */}
        {product.scanSpace?.enabled && <Pressable onPress={() => router.push('/(tabs)/scanspace')} style={[styles.scanCard, {
        backgroundColor: colors.accentSoft,
        borderColor: colors.accent
      }]}>
            <MaterialCommunityIcons name="cube-scan" size={26} color={colors.accent} />
            <View style={{
          flex: 1,
          gap: 2
        }}>
              <Text style={[styles.scanCardTitle, {
            color: colors.ink
          }]}>
                Room Planning Available
              </Text>
              <Text style={[styles.scanCardDesc, {
            color: colors.muted
          }]}>
                Preview this {product.scanSpace.materialType === 'object' ? 'item with real 3D sizing' : 'finish'} in
                ScanSpace room planner.
              </Text>
            </View>
            <Ionicons name="arrow-forward" size={18} color={colors.accent} />
          </Pressable>}

        {/* Trust Assurances */}
        <View style={styles.benefits}>
          {[{
          icon: 'storefront-outline',
          title: 'Branch Pickup',
          desc: 'Collect and inspect directly at your chosen store.'
        }, {
          icon: 'calendar-outline',
          title: 'Scheduled branch pickup',
          desc: 'Hold available items online and pay at pickup.'
        }, {
          icon: 'shield-checkmark-outline',
          title: 'Trade-Tested Quality',
          desc: 'Authentic hardware backed by store warranty.'
        }].map(item => <View key={item.title} style={[styles.benefitRow, {
          backgroundColor: colors.surface
        }]}>
              <Ionicons name={item.icon} size={22} color={colors.accent} />
              <View style={{
            flex: 1,
            gap: 2
          }}>
                <Text style={[styles.benefitTitle, {
              color: colors.ink
            }]}>
                  {item.title}
                </Text>
                <Text style={[styles.benefitDesc, {
              color: colors.muted
            }]}>
                  {item.desc}
                </Text>
              </View>
            </View>)}
        </View>

        {/* Description & Specifications */}
        <View style={styles.detailsSection}>
          <Text style={[styles.sectionTitle, {
          color: colors.ink
        }]}>
            Product Details
          </Text>
          <View style={[styles.detailCard, {
          backgroundColor: colors.surface
        }]}>
            <Text style={[styles.subHeading, {
            color: colors.ink
          }]}>
              Description
            </Text>
            <Text style={[styles.bodyText, {
            color: colors.muted
          }]}>
              {product.description}
            </Text>
          </View>

          <View style={[styles.detailCard, {
          backgroundColor: colors.surface
        }]}>
            <Text style={[styles.subHeading, {
            color: colors.ink
          }]}>
              Specifications
            </Text>
            {[['Product Name', product.name], ['SKU', product.sku], ['Brand', product.brand], ['Category', product.category], ['Unit of Measure', product.unit], ['Price', `${formatPrice(product.sellingPrice)} per ${product.unit}`]].map(([label, value], index) => <View key={label} style={[styles.specRow, index > 0 && {
            borderTopWidth: 1,
            borderTopColor: colors.line
          }]}>
                <Text style={[styles.specLabel, {
              color: colors.muted
            }]}>
                  {label}
                </Text>
                <Text style={[styles.specValue, {
              color: colors.ink
            }]}>
                  {value}
                </Text>
              </View>)}
          </View>
        </View>

        {/* Related Products */}
        {relatedProducts.length > 0 && <View style={styles.detailsSection}>
            <Text style={[styles.sectionTitle, {
          color: colors.ink
        }]}>
              You may also need
            </Text>
            <View style={styles.relatedGrid}>
              {relatedProducts.map(item => <View key={item._id} style={styles.relatedCard}>
                  <Pressable onPress={() => router.push(`/product/${item._id}`)} style={{
              flex: 1
            }}>
                    <View style={[styles.relatedImg, {
                backgroundColor: colors.surface
              }]}>
                      <ProductVisual product={item} size={42} />
                    </View>
                    <Text style={[styles.relatedName, {
                color: colors.ink
              }]} numberOfLines={2}>
                      {item.name}
                    </Text>
                    <Text style={[styles.relatedPrice, {
                color: colors.ink
              }]}>
                      {formatPrice(item.sellingPrice)}
                    </Text>
                  </Pressable>
                  <Pressable onPress={() => addItem({
              id: item._id,
              name: item.name,
              price: item.sellingPrice,
              unit: item.unit
            })} style={[styles.relatedBtn, {
              borderColor: colors.line
            }]}>
                    <Text style={[styles.relatedBtnText, {
                color: colors.ink
              }]}>
                      Add to cart
                    </Text>
                  </Pressable>
                </View>)}
            </View>
          </View>}
      </ScrollView>

      <BranchPickerModal visible={branchModalOpen} selectedBranchId={branchId} onSelect={setBranchId} onClose={() => setBranchModalOpen(false)} />
    </View>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  topBar: {
    borderBottomWidth: 1,
    paddingHorizontal: Spacing.lg,
    paddingBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12
  },
  topTitle: {
    flex: 1,
    textAlign: 'center',
    fontSize: 15,
    fontWeight: '600'
  },
  roundBtn: {
    width: 40,
    height: 40,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative'
  },
  badge: {
    position: 'absolute',
    top: -2,
    right: -2,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  badgeText: {
    fontSize: 10,
    fontWeight: '700'
  },
  content: {
    padding: Spacing.lg,
    paddingBottom: 48,
    gap: 18
  },
  stage: {
    aspectRatio: 1.15,
    borderRadius: Radii.card,
    overflow: 'hidden'
  },
  headerMeta: {
    gap: 8
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10
  },
  brandTag: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: Radii.pill
  },
  brandTagText: {
    fontSize: 12,
    fontWeight: '600'
  },
  skuText: {
    fontSize: 12
  },
  title: {
    fontSize: 25,
    fontWeight: '700',
    lineHeight: 31,
    letterSpacing: -0.6
  },
  priceBox: {
    padding: Spacing.lg,
    borderRadius: Radii.cardSm,
    gap: 6
  },
  priceRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 6
  },
  price: {
    fontSize: 26,
    fontWeight: '700',
    letterSpacing: -0.5
  },
  unit: {
    fontSize: 14
  },
  priceNote: {
    fontSize: 12,
    lineHeight: 18
  },
  stockCard: {
    padding: Spacing.lg,
    borderRadius: Radii.cardSm,
    borderWidth: 1,
    gap: 12
  },
  stockLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  stockTitle: {
    fontSize: 15,
    fontWeight: '600'
  },
  branchSelectBtn: {
    minHeight: 46,
    borderRadius: Radii.field,
    borderWidth: 1,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8
  },
  branchSelectText: {
    fontSize: 14,
    fontWeight: '500',
    flex: 1
  },
  statusPill: {
    padding: 12,
    borderRadius: Radii.field,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10
  },
  statusDot: {
    width: 9,
    height: 9,
    borderRadius: Radii.pill,
    marginTop: 5
  },
  statusHeading: {
    fontSize: 13,
    fontWeight: '600'
  },
  statusSub: {
    fontSize: 12,
    lineHeight: 17
  },
  actionsBlock: {
    gap: 10
  },
  qtyRow: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'center'
  },
  qtyControl: {
    height: 48,
    borderRadius: Radii.pill,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center'
  },
  qtyBtn: {
    width: 42,
    height: 46,
    alignItems: 'center',
    justifyContent: 'center'
  },
  qtyValue: {
    minWidth: 34,
    textAlign: 'center',
    fontSize: 16,
    fontWeight: '600'
  },
  addPrimaryBtn: {
    flex: 1,
    minHeight: 48,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: 16
  },
  addPrimaryText: {
    fontSize: 15,
    fontWeight: '600'
  },
  viewCartBtn: {
    minHeight: 46,
    borderRadius: Radii.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center'
  },
  viewCartText: {
    fontSize: 14,
    fontWeight: '600'
  },
  scanCard: {
    padding: Spacing.lg,
    borderRadius: Radii.cardSm,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  scanCardTitle: {
    fontSize: 14,
    fontWeight: '700'
  },
  scanCardDesc: {
    fontSize: 12,
    lineHeight: 17
  },
  benefits: {
    gap: 8
  },
  benefitRow: {
    padding: 14,
    borderRadius: Radii.field,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12
  },
  benefitTitle: {
    fontSize: 14,
    fontWeight: '600'
  },
  benefitDesc: {
    fontSize: 12,
    lineHeight: 17
  },
  detailsSection: {
    gap: 12,
    marginTop: 6
  },
  sectionTitle: {
    fontSize: 20,
    fontWeight: '700',
    letterSpacing: -0.4
  },
  detailCard: {
    padding: Spacing.lg,
    borderRadius: Radii.cardSm,
    gap: 10
  },
  subHeading: {
    fontSize: 15,
    fontWeight: '600'
  },
  bodyText: {
    fontSize: 14,
    lineHeight: 22
  },
  specRow: {
    paddingVertical: 10,
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 16
  },
  specLabel: {
    fontSize: 13,
    flex: 1
  },
  specValue: {
    fontSize: 13,
    fontWeight: '600',
    flex: 1.4,
    textAlign: 'right'
  },
  relatedGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12
  },
  relatedCard: {
    width: '48%',
    gap: 8
  },
  relatedImg: {
    aspectRatio: 1,
    borderRadius: Radii.field,
    overflow: 'hidden',
    marginBottom: 6
  },
  relatedName: {
    fontSize: 13,
    fontWeight: '600',
    lineHeight: 18
  },
  relatedPrice: {
    fontSize: 14,
    fontWeight: '700',
    marginTop: 2
  },
  relatedBtn: {
    minHeight: 36,
    borderRadius: Radii.pill,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center'
  },
  relatedBtnText: {
    fontSize: 12,
    fontWeight: '600'
  },
  notFound: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.xxl,
    gap: 12
  },
  notFoundTitle: {
    fontSize: 22,
    fontWeight: '700'
  },
  notFoundText: {
    fontSize: 14,
    textAlign: 'center',
    marginBottom: 8
  },
  primaryBtn: {
    minHeight: 46,
    paddingHorizontal: 22,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  primaryBtnText: {
    fontSize: 15,
    fontWeight: '600'
  }
});
