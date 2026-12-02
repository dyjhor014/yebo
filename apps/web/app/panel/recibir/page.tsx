import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ReceiveSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Recibir encomienda · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <ReceiveSection />
    </Suspense>
  );
}
