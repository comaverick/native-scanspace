import { Asset } from 'expo-asset';
import * as Font from 'expo-font';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { InstrumentSans_400Regular } from '@expo-google-fonts/instrument-sans/400Regular';
import { InstrumentSans_500Medium } from '@expo-google-fonts/instrument-sans/500Medium';
import { InstrumentSans_600SemiBold } from '@expo-google-fonts/instrument-sans/600SemiBold';

/** Text with no font of its own gets the shop's font too, in its own weight. On the phone it keeps the phone's font. */
export function addFontOnWeb() {
  if (typeof document === 'undefined' || document.getElementById('shop-font')) return;
  const style = document.createElement('style');
  style.id = 'shop-font';
  style.textContent = [[400, InstrumentSans_400Regular], [500, InstrumentSans_500Medium], ['600 900', InstrumentSans_600SemiBold]]
    .map(([weight, file]) => `@font-face { font-family: "Instrument Sans"; font-weight: ${weight}; font-display: swap; src: url("${Asset.fromModule(file).uri}"); }`)
    .join('\n') + '\n[class*="css-text"]:not([class*="r-fontFamily"]) { font-family: "Instrument Sans", system-ui, sans-serif; }';
  document.head.append(style);
}

export const inExpoGo = false;
export async function loadFontInExpoGo() {}

/**
 * In a browser the room screens' icons are fetched with the page. Asked for only when a room opens, they waited behind
 * its hundreds of photos for more than expo-font's 12 s, and its error covered the room.
 */
export function loadIconsOnWeb() {
  if (typeof document === 'undefined') return;
  Font.loadAsync({ ...Ionicons.font, ...MaterialCommunityIcons.font }).catch(() => {});
}
