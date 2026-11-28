import React, { useMemo, useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { AppHeader } from '@/components/AppHeader';
import { BrandLogo } from '@/components/BrandLogo';
import { CategoryIcon } from '@/components/CategoryIcon';
import { Radii, Spacing } from '@/constants/theme';
import { STORE_PRODUCTS } from '@/data/catalog';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { useReservationCart } from '@/store/cartStore';

const heroImage = require('@/assets/store/hardware-hero-minimal.webp');
const scanSpaceImage = require('@/assets/store/scanspace-room-feature.webp');

export default function HomeScreen() {
  const {
    colors
  } = useShopTheme();
  const showCart = useReservationCart(s => s.show);
  const [searchText, setSearchText] = useState('');
  const categories = useMemo(() => [...new Set(STORE_PRODUCTS.map(product => product.category || 'Other'))].sort((a, b) => a.localeCompare(b)), []);
  function submitSearch() {
    const trimmed = searchText.trim();
    router.push({
      pathname: '/(tabs)/products',
      params: trimmed ? {
        search: trimmed
      } : {}
    });
  }
  return <View style={[styles.screen, {
    backgroundColor: colors.background
  }]}>
      <AppHeader />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
        {/* Search bar */}
        <View style={[styles.searchBar, {
        backgroundColor: colors.surface,
        borderColor: colors.line
      }]}>
          <Ionicons name="search-outline" size={19} color={colors.muted} />
          <TextInput style={[styles.searchInput, {
          color: colors.ink
        }]} placeholder="Search products, tools, paint…" placeholderTextColor={colors.muted} value={searchText} onChangeText={setSearchText} returnKeyType="search" onSubmitEditing={submitSearch} />
          {searchText.length > 0 && <Pressable onPress={() => setSearchText('')} accessibilityLabel="Clear search" hitSlop={8}>
              <Ionicons name="close-circle" size={18} color={colors.muted} />
            </Pressable>}
          <Pressable onPress={submitSearch} accessibilityLabel="Show search results" style={[styles.searchGo, {
          backgroundColor: colors.accentSoft
        }]}>
            <Ionicons name="arrow-forward" size={16} color={colors.accent} />
          </Pressable>
        </View>

        {/* Hero Card */}
        <View style={[styles.heroCard, {
        backgroundColor: colors.surface
      }]}>
          <View style={styles.heroCopy}>
            <Text style={[styles.heroTitle, {
            color: colors.ink
          }]}>
              Everything for{'\n'}your next project.
            </Text>
            <Text style={[styles.heroSubtitle, {
            color: colors.muted
          }]}>
              Tools and materials for home and trade.
            </Text>
            <Pressable onPress={() => router.push('/(tabs)/products')} style={({
            pressed
          }) => [styles.primaryButton, {
            backgroundColor: colors.accent
          }, pressed && {
            opacity: 0.9,
            transform: [{
              scale: 0.98
            }]
          }]}>
              <Text style={[styles.primaryButtonText, {
              color: colors.onAccent
            }]}>
                Shop products
              </Text>
              <Ionicons name="arrow-forward" size={17} color={colors.onAccent} />
            </Pressable>
          </View>
          <Image source={heroImage} resizeMode="cover" style={styles.heroImage} accessibilityLabel="Cordless drill, paint and tools arranged on a light workbench" />
        </View>

        {/* Shop by category */}
        <View style={styles.section}>
          <Text style={[styles.sectionTitle, {
          color: colors.ink
        }]}>
            Shop by category
          </Text>
          <Text style={[styles.sectionSubtitle, {
          color: colors.muted
        }]}>
            Find the right supplies for the job.
          </Text>

          <View style={styles.categoryGrid}>
            {categories.map(category => <Pressable key={category} onPress={() => router.push({
            pathname: '/(tabs)/products',
            params: {
              category
            }
          })} style={({
            pressed
          }) => [styles.categoryCard, {
            backgroundColor: pressed ? colors.accentSoft : colors.surface
          }]}>
                <View style={styles.categoryTopRow}>
                  <CategoryIcon category={category} size={28} color={colors.muted} />
                  <Ionicons name="arrow-forward" size={16} color={colors.muted} />
                </View>
                <Text style={[styles.categoryName, {
              color: colors.ink
            }]}>
                  {category}
                </Text>
              </Pressable>)}
          </View>
        </View>

        {/* ScanSpace Feature Section */}
        <View style={styles.section}>
          <View style={styles.scanImageWrap}>
            <Image source={scanSpaceImage} resizeMode="cover" style={styles.scanImage} accessibilityLabel="A bright living room with natural finishes" />
          </View>
          <View style={styles.scanCopy}>
            <Text style={[styles.eyebrow, {
            color: colors.muted
          }]}>
              ScanSpace · iPhone Room Planner
            </Text>
            <Text style={[styles.scanTitle, {
            color: colors.ink
          }]}>
              See your space before you build.
            </Text>
            <Text style={[styles.scanDesc, {
            color: colors.muted
          }]}>
              Measure rooms with your iPhone camera and motion sensors, preview wall
              paints and flooring in 3D, and estimate materials in seconds.
            </Text>
            <Pressable onPress={() => router.push('/(tabs)/scanspace')} style={styles.textLinkBtn}>
              <Text style={[styles.textLinkLabel, {
              color: colors.accent
            }]}>
                Explore ScanSpace
              </Text>
              <Ionicons name="arrow-forward" size={17} color={colors.accent} />
            </Pressable>
          </View>
        </View>

        {/* Easy Branch Pickup */}
        <View style={[styles.pickupSection, {
        borderTopColor: colors.line
      }]}>
          <View style={styles.pickupHeader}>
            <Ionicons name="location-outline" size={26} color={colors.muted} />
            <Text style={[styles.sectionTitle, {
            color: colors.ink,
            textAlign: 'center'
          }]}>
              Easy branch pickup
            </Text>
            <Text style={[styles.sectionSubtitle, {
            color: colors.muted,
            textAlign: 'center'
          }]}>
              Get your supplies in a few simple steps.
            </Text>
          </View>

          <View style={styles.stepsList}>
            {[{
            num: '1',
            title: 'Shop supplies',
            desc: 'Find the items you need and check stock by branch.'
          }, {
            num: '2',
            title: 'Reserve at your branch',
            desc: 'Choose your pickup branch, date, and time.'
          }, {
            num: '3',
            title: 'Collect and pay',
            desc: 'Show your pickup reference before the hold expires.'
          }].map(step => <View key={step.num} style={styles.stepRow}>
                <View style={[styles.stepBadge, {
              backgroundColor: colors.surface
            }]}>
                  <Text style={[styles.stepNum, {
                color: colors.muted
              }]}>
                    {step.num}
                  </Text>
                </View>
                <View style={styles.stepCopy}>
                  <Text style={[styles.stepTitle, {
                color: colors.ink
              }]}>
                    {step.title}
                  </Text>
                  <Text style={[styles.stepDesc, {
                color: colors.muted
              }]}>
                    {step.desc}
                  </Text>
                </View>
              </View>)}
          </View>

          <Pressable onPress={showCart} style={({
          pressed
        }) => [styles.outlineButton, {
          borderColor: colors.line
        }, pressed && {
          backgroundColor: colors.surface
        }]}>
            <Text style={[styles.outlineButtonText, {
            color: colors.ink
          }]}>
              View cart
            </Text>
            <Ionicons name="arrow-forward" size={17} color={colors.ink} />
          </Pressable>
        </View>

        {/* Footer */}
        <View style={[styles.footer, {
        borderTopColor: colors.line
      }]}>
          <BrandLogo width={150} />
          <Text style={[styles.footerTagline, {
          color: colors.muted
        }]}>
            Dependable supplies for home and trade.
          </Text>
          <View style={styles.footerLinks}>
            <Pressable onPress={() => router.push('/(tabs)/products')}>
              <Text style={[styles.footerLink, {
              color: colors.muted
            }]}>
                Products
              </Text>
            </Pressable>
            <Pressable onPress={() => router.push('/(tabs)/scanspace')}>
              <Text style={[styles.footerLink, {
              color: colors.muted
            }]}>
                ScanSpace
              </Text>
            </Pressable>
            <Pressable onPress={() => router.push('/(tabs)/reservations')}>
              <Text style={[styles.footerLink, {
              color: colors.muted
            }]}>
                Reservations
              </Text>
            </Pressable>
          </View>
          <Text style={[styles.footerLegal, {
          color: colors.muted
        }]}>
            © {new Date().getFullYear()} Anchor Hardware. Prices and stock may
            change. Confirm with your branch.
          </Text>
        </View>
      </ScrollView>
    </View>;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1
  },
  content: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg,
    paddingBottom: 40,
    gap: 28
  },
  searchBar: {
    minHeight: 46,
    borderRadius: Radii.pill,
    borderWidth: 1,
    paddingLeft: 14,
    paddingRight: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 10
  },
  searchGo: {
    width: 34,
    height: 34,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  heroCard: {
    borderRadius: Radii.card,
    overflow: 'hidden'
  },
  heroCopy: {
    padding: Spacing.xxl,
    paddingBottom: Spacing.xl
  },
  heroTitle: {
    fontSize: 32,
    fontWeight: '700',
    lineHeight: 36,
    letterSpacing: -1
  },
  heroSubtitle: {
    marginTop: 12,
    marginBottom: 20,
    fontSize: 15,
    lineHeight: 22
  },
  primaryButton: {
    alignSelf: 'flex-start',
    minHeight: 48,
    paddingHorizontal: 22,
    borderRadius: Radii.pill,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '600'
  },
  heroImage: {
    width: '100%',
    height: 210
  },
  section: {
    gap: 12
  },
  sectionTitle: {
    fontSize: 25,
    fontWeight: '700',
    letterSpacing: -0.7
  },
  sectionSubtitle: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 4
  },
  categoryGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10
  },
  categoryCard: {
    width: '48.4%',
    minHeight: 92,
    padding: 14,
    borderRadius: Radii.cardSm,
    justifyContent: 'space-between',
    gap: 12
  },
  categoryTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between'
  },
  categoryName: {
    fontSize: 14,
    fontWeight: '600'
  },
  scanImageWrap: {
    borderRadius: Radii.card,
    overflow: 'hidden',
    aspectRatio: 1.45
  },
  scanImage: {
    width: '100%',
    height: '100%'
  },
  scanCopy: {
    paddingHorizontal: 4,
    gap: 10
  },
  eyebrow: {
    fontSize: 13,
    fontWeight: '600'
  },
  scanTitle: {
    fontSize: 28,
    fontWeight: '700',
    lineHeight: 33,
    letterSpacing: -0.8
  },
  scanDesc: {
    fontSize: 15,
    lineHeight: 22
  },
  textLinkBtn: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    alignSelf: 'flex-start'
  },
  textLinkLabel: {
    fontSize: 15,
    fontWeight: '600'
  },
  pickupSection: {
    paddingTop: 28,
    borderTopWidth: 1,
    alignItems: 'center',
    gap: 24
  },
  pickupHeader: {
    alignItems: 'center',
    gap: 8
  },
  stepsList: {
    width: '100%',
    gap: 18,
    paddingHorizontal: 4
  },
  stepRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 14
  },
  stepBadge: {
    width: 30,
    height: 30,
    borderRadius: Radii.pill,
    alignItems: 'center',
    justifyContent: 'center'
  },
  stepNum: {
    fontSize: 13,
    fontWeight: '600'
  },
  stepCopy: {
    flex: 1,
    gap: 3
  },
  stepTitle: {
    fontSize: 14,
    fontWeight: '600'
  },
  stepDesc: {
    fontSize: 13,
    lineHeight: 19
  },
  outlineButton: {
    minHeight: 48,
    paddingHorizontal: 24,
    borderRadius: Radii.pill,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8
  },
  outlineButtonText: {
    fontSize: 14,
    fontWeight: '600'
  },
  footer: {
    paddingTop: 24,
    borderTopWidth: 1,
    gap: 12
  },
  footerTagline: {
    fontSize: 13
  },
  footerLinks: {
    flexDirection: 'row',
    gap: 20,
    paddingVertical: 4
  },
  footerLink: {
    fontSize: 13,
    fontWeight: '500'
  },
  footerLegal: {
    fontSize: 11,
    lineHeight: 17
  }
});
