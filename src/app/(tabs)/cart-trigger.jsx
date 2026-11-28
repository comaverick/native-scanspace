import React from 'react';
import { View } from 'react-native';

/**
 * Dummy route for the Cart tab button; tabPress is intercepted in (tabs)/_layout.tsx
 * to open the global Reservation Cart sheet without leaving the current screen.
 */
export default function CartTabPlaceholder() {
  return <View />;
}
