import type { Metadata } from 'next';
import { QuickSaleSection } from '@/components/panel/sections';

export const metadata: Metadata = {
  title: 'Venta rápida de vehículo · Panel · YEBO',
  robots: { index: false },
};

export default function Page() {
  return <QuickSaleSection />;
}
