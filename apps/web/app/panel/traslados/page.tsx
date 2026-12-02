import type { Metadata } from 'next';
import { Suspense } from 'react';
import { TransfersSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Traslados · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <TransfersSection />
    </Suspense>
  );
}
