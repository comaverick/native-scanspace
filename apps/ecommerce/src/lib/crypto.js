import * as Crypto from 'expo-crypto';

export function randomUuid() {
  if (typeof Crypto.randomUUID === 'function') {
    return Crypto.randomUUID();
  }
  return `id_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function randomHex(byteLength = 24) {
  const bytes = Crypto.getRandomBytes(byteLength);
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
}
