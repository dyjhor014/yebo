import type { Metadata } from 'next';
import { Suspense } from 'react';
import { OrdersSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Pedidos de carga · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <OrdersSection />
    </Suspense>
  );
}
