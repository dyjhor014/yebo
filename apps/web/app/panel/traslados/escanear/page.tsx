import type { Metadata } from 'next';
import { Suspense } from 'react';
import { TransferReceiveSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Recibir un traslado · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <TransferReceiveSection />
    </Suspense>
  );
}
