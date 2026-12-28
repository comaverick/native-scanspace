import React from 'react';
import { KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Icon } from '@/components/ui/Icon';
import { Rise } from '@/components/ui/Moves';
import { Radii, Type } from '@/constants/theme';
import { usePage } from '@/hooks/use-page';
import { useShopTheme } from '@/hooks/use-shop-theme';

/**
 * A page that slides over the one below: the phone's own sheet, and on a wide browser window a panel in the middle, or at
 * the right side with `drawer`. `start` stands beside the close button.
 */
export function Sheet({ visible, title, onClose, start, drawer = false, children }) {
  const { desktop } = usePage();
  const { colors } = useShopTheme();
  return <Modal visible={visible} transparent={desktop} animationType={desktop ? 'fade' : 'slide'} presentationStyle={desktop ? 'overFullScreen' : 'pageSheet'} onRequestClose={onClose}>
      {desktop ? <View style={[styles.behind, drawer && styles.behindDrawer]}>
          <Pressable onPress={onClose} accessibilityLabel="Close" style={[styles.scrim, { backgroundColor: colors.overlay }]} />
          <Rise by={drawer ? 0 : 16} across={drawer ? 80 : 0} style={drawer ? styles.drawer : styles.panel}>
            <SheetPage title={title} onClose={onClose} start={start} style={[styles.sheet, drawer ? styles.sheetDrawer : styles.sheetPanel]}>{children}</SheetPage>
          </Rise>
        </View> : <SheetPage title={title} onClose={onClose} start={start} style={styles.page}>{children}</SheetPage>}
    </Modal>;
}

function SheetPage({ title, onClose, start, style, children }) {
  const { colors } = useShopTheme();
  const insets = useSafeAreaInsets();
  const isIOS = Platform.OS === 'ios';
  return <KeyboardAvoidingView behavior={isIOS ? 'padding' : undefined} style={[style, { backgroundColor: colors.background, borderColor: colors.line, paddingTop: isIOS ? 8 : insets.top }]}>
      {isIOS ? <View style={[styles.grabber, { backgroundColor: colors.fillStrong }]} /> : null}
      <View style={styles.top}>
        <Text accessibilityRole="header" style={[Type.title1, styles.title, { color: colors.ink }]} numberOfLines={1}>{title}</Text>
        {start}
        <Pressable onPress={onClose} hitSlop={4} accessibilityRole="button" accessibilityLabel="Close" style={({ pressed }) => [styles.close, { backgroundColor: colors.fill, opacity: pressed ? 0.6 : 1 }]}>
          <Icon sf="xmark" ion="close" size={18} strokeWidth={1.9} color={colors.ink} />
        </Pressable>
      </View>
      {children}
    </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  behind: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  behindDrawer: { alignItems: 'flex-end', justifyContent: 'flex-start', padding: 0 },
  scrim: { ...StyleSheet.absoluteFill },
  panel: { width: 520, maxWidth: '100%', maxHeight: '100%' },
  drawer: { width: 480, height: '100%' },
  sheet: { flexShrink: 1 },
  sheetPanel: { borderRadius: Radii.panel, borderWidth: 1, overflow: 'hidden' },
  sheetDrawer: { flex: 1, borderLeftWidth: 1 },
  grabber: { alignSelf: 'center', width: 36, height: 5, borderRadius: Radii.pill },
  top: { minHeight: 72, paddingLeft: 16, paddingRight: 16, flexDirection: 'row', alignItems: 'center', gap: 12 },
  title: { flex: 1 },
  close: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' }
});
