import AsyncStorage from '@react-native-async-storage/async-storage';

export async function storageGet(key) {
  try {
    return await AsyncStorage.getItem(key);
  } catch {
    return null;
  }
}

export async function storageSet(key, value) {
  try {
    await AsyncStorage.setItem(key, value);
  } catch {
    // App continues working in memory if device storage is unavailable.
  }
}

export async function storageRemove(key) {
  try {
    await AsyncStorage.removeItem(key);
  } catch {
    // Ignore storage removal errors.
  }
}
