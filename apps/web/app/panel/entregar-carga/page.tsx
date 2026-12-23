import type { Metadata } from 'next';
import { Suspense } from 'react';
import { DeliverCargoSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Entregar carga · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <DeliverCargoSection />
    </Suspense>
  );
}
