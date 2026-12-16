import type { Metadata } from 'next';
import { NewOrderSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Nuevo pedido · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return <NewOrderSection />;
}
