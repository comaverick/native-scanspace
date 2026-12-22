import { useColorScheme } from 'react-native';
import { ShopColors, Type } from '@/constants/theme';
import { useStoreAppearance } from '@/store/appearanceStore';

export function useShopTheme() {
  // useColorScheme() reflects Appearance.setColorScheme overrides on native, but we still
  // resolve from the store so web (where overrides are unsupported) honours the setting.
  const systemScheme = useColorScheme();
  const appearance = useStoreAppearance(state => state.appearance);
  const scheme = appearance === 'system' ? systemScheme === 'dark' ? 'dark' : 'light' : appearance;
  return {
    scheme,
    isDark: scheme === 'dark',
    colors: ShopColors[scheme],
    type: Type
  };
}
