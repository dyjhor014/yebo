import type { Metadata } from 'next';
import { SellSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Vender pasaje · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return <SellSection />;
}
