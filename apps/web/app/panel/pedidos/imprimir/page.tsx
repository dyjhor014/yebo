import type { Metadata } from 'next';
import { Suspense } from 'react';
import { QuotePrintSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Cotización · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <QuotePrintSection />
    </Suspense>
  );
}
