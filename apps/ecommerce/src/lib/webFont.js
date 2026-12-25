import { Platform } from 'react-native';
import { Asset } from 'expo-asset';
import * as Font from 'expo-font';
import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold } from '@expo-google-fonts/inter';

/** In a browser, text with no font of its own gets Inter too, in its own weight. On the phone it keeps the phone's font. */
export function addInterOnWeb() {
  if (Platform.OS !== 'web' || typeof document === 'undefined' || document.getElementById('inter')) return;
  const style = document.createElement('style');
  style.id = 'inter';
  style.textContent = [[400, Inter_400Regular], [500, Inter_500Medium], [600, Inter_600SemiBold], ['700 900', Inter_700Bold]]
    .map(([weight, file]) => `@font-face { font-family: Inter; font-weight: ${weight}; font-display: swap; src: url("${Asset.fromModule(file).uri}"); }`)
    .join('\n') + '\n[class*="css-text"]:not([class*="r-fontFamily"]) { font-family: Inter, sans-serif; }';
  document.head.append(style);
}

/**
 * In a browser the room screens' icons are fetched with the page. Asked for only when a room opens, they waited behind
 * its hundreds of photos for more than expo-font's 12 s, and its error covered the room.
 */
export function loadIconsOnWeb() {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return;
  Font.loadAsync({ ...Ionicons.font, ...MaterialCommunityIcons.font }).catch(() => {});
}
