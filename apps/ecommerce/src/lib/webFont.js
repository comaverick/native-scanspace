import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Font from 'expo-font';

// The phone has the shop's font and the icons built in (app.json); a browser fetches them: see webFont.web.js.
export function addFontOnWeb() {}
export function loadIconsOnWeb() {}

/** Expo Go is somebody else's app, without our font in it, so there it is fetched before the first screen shows. */
export const inExpoGo = __DEV__ && Constants.executionEnvironment === ExecutionEnvironment.StoreClient;

export async function loadFontInExpoGo() {
  if (!__DEV__ || !inExpoGo) return;
  await Font.loadAsync([{
    fontFamily: 'Instrument Sans',
    fontDefinitions: [
      { weight: 400, path: require('@expo-google-fonts/instrument-sans/400Regular/InstrumentSans_400Regular.ttf') },
      { weight: 500, path: require('@expo-google-fonts/instrument-sans/500Medium/InstrumentSans_500Medium.ttf') },
      { weight: 600, path: require('@expo-google-fonts/instrument-sans/600SemiBold/InstrumentSans_600SemiBold.ttf') }
    ]
  }]).catch(() => {});
}
