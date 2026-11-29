import type { Metadata } from 'next';
import { BookingSettingsSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Ajustes de venta · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return <BookingSettingsSection />;
}
