import type { Metadata } from 'next';
import { ManifestSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Manifiesto · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return <ManifestSection />;
}
