import { Asset } from 'expo-asset';
import * as Font from 'expo-font';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { HankenGrotesk_400Regular } from '@expo-google-fonts/hanken-grotesk/400Regular';
import { HankenGrotesk_500Medium } from '@expo-google-fonts/hanken-grotesk/500Medium';
import { HankenGrotesk_600SemiBold } from '@expo-google-fonts/hanken-grotesk/600SemiBold';

/** Text with no font of its own gets the shop's font too, in its own weight. On the phone it keeps the phone's font. */
export function addFontOnWeb() {
  if (typeof document === 'undefined' || document.getElementById('shop-font')) return;
  const style = document.createElement('style');
  style.id = 'shop-font';
  style.textContent = [[400, HankenGrotesk_400Regular], [500, HankenGrotesk_500Medium], ['600 900', HankenGrotesk_600SemiBold]]
    .map(([weight, file]) => `@font-face { font-family: "Hanken Grotesk"; font-weight: ${weight}; font-display: swap; src: url("${Asset.fromModule(file).uri}"); }`)
    .join('\n') + '\n[class*="css-text"]:not([class*="r-fontFamily"]) { font-family: "Hanken Grotesk", sans-serif; }';
  document.head.append(style);
}

/**
 * In a browser the room screens' icons are fetched with the page. Asked for only when a room opens, they waited behind
 * its hundreds of photos for more than expo-font's 12 s, and its error covered the room.
 */
export function loadIconsOnWeb() {
  if (typeof document === 'undefined') return;
  Font.loadAsync({ ...Ionicons.font, ...MaterialCommunityIcons.font }).catch(() => {});
}
