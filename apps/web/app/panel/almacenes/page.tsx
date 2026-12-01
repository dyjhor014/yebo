import type { Metadata } from 'next';
import { WarehousesSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Almacenes · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return <WarehousesSection />;
}
