import type { Metadata } from 'next';
import { RatesSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Tarifario · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return <RatesSection />;
}
