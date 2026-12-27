import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Button } from '@/components/ui/Button';
import { Radii, Type } from '@/constants/theme';
import { useShopTheme } from '@/hooks/use-shop-theme';
import { useQuestion } from '@/lib/ask';

/** Shows the question of `ask` in a browser, over whatever is open. */
export function AskDialog() {
  const { colors } = useShopTheme();
  const question = useQuestion(s => s.question);
  if (!question) return null;
  const { title, message, yes, no, answer } = question;
  return <Modal visible transparent animationType="fade" onRequestClose={() => answer(false)}>
      <View style={styles.behind}>
        <Pressable onPress={() => answer(false)} accessibilityLabel={no} style={[styles.scrim, { backgroundColor: colors.overlay }]} />
        <View accessibilityRole="alert" style={[styles.card, { backgroundColor: colors.background, borderColor: colors.line }]}>
          <Text accessibilityRole="header" style={[Type.title2, { color: colors.ink }]}>{title}</Text>
          {message ? <Text style={[Type.body, { color: colors.muted }]}>{message}</Text> : null}
          <View style={styles.buttons}>
            <Button title={no} quiet small onPress={() => answer(false)} style={styles.button} />
            <Button title={yes} danger small onPress={() => answer(true)} style={styles.button} />
          </View>
        </View>
      </View>
    </Modal>;
}

const styles = StyleSheet.create({
  behind: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16 },
  scrim: { ...StyleSheet.absoluteFill },
  card: { width: 400, maxWidth: '100%', borderRadius: Radii.panel, borderWidth: 1, padding: 20, gap: 8 },
  buttons: { flexDirection: 'row', gap: 12, marginTop: 12 },
  button: { flex: 1, paddingHorizontal: 12 }
});
