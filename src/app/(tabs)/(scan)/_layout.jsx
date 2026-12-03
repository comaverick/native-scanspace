import React from 'react';
import { TabStackLayout } from '@/components/TabStackLayout';

export const unstable_settings = {
  initialRouteName: 'scanspace'
};

export default function ScanStackLayout() {
  return <TabStackLayout initialRouteName="scanspace" />;
}
