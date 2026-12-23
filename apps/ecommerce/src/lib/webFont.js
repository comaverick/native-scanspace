import { Platform } from 'react-native';
import { Asset } from 'expo-asset';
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
