import { createContext, useContext } from 'react';
import { useColorScheme } from 'react-native';
import { ShopColors, Type } from '@/constants/theme';
import { useStoreAppearance } from '@/store/appearanceStore';

/** With the value 'dark', what is inside keeps the dark look when the shop is light, as on a photo. */
export const SchemeOf = createContext(null);

export function useShopTheme() {
  // useColorScheme() reflects Appearance.setColorScheme overrides on native, but we still
  // resolve from the store so web (where overrides are unsupported) honours the setting.
  const systemScheme = useColorScheme();
  const appearance = useStoreAppearance(state => state.appearance);
  const own = useContext(SchemeOf);
  const scheme = own || (appearance === 'system' ? systemScheme === 'dark' ? 'dark' : 'light' : appearance);
  return {
    scheme,
    isDark: scheme === 'dark',
    colors: ShopColors[scheme],
    type: Type
  };
}
