import { useColorScheme } from 'react-native';
import { ShopColors } from '@/constants/theme';
import { useStoreAppearance } from '@/store/appearanceStore';

export function useShopTheme() {
  const systemScheme = useColorScheme();
  const appearance = useStoreAppearance(state => state.appearance);
  const scheme = appearance === 'system' ? systemScheme === 'dark' ? 'dark' : 'light' : appearance;
  return {
    scheme,
    isDark: scheme === 'dark',
    colors: ShopColors[scheme]
  };
}
