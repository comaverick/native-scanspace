import Constants from 'expo-constants';

/** Which build made a scan. The build number and commit are set by the IPA workflow; local builds have neither. */
export const APP_BUILD = {
  version: Constants.expoConfig?.version || '',
  buildNumber: process.env.EXPO_PUBLIC_APP_BUILD_NUMBER || '',
  commit: process.env.EXPO_PUBLIC_APP_COMMIT || 'local'
};
