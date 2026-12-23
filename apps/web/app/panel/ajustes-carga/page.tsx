import type { Metadata } from 'next';
import { CargoSettingsSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Ajustes de carga · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return <CargoSettingsSection />;
}
