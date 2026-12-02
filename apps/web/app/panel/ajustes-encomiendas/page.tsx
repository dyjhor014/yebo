import type { Metadata } from 'next';
import { ParcelSettingsSection } from '@/components/panel/sections';

export const metadata: Metadata = {
  title: 'Ajustes de encomiendas · Panel · YEBO',
  robots: { index: false },
};

export default function Page() {
  return <ParcelSettingsSection />;
}
