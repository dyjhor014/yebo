import type { Metadata } from 'next';
import { CargoManifestSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Manifiesto de carga · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return <CargoManifestSection />;
}
