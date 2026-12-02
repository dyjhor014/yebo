import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ParcelPrintSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Imprimir · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <ParcelPrintSection />
    </Suspense>
  );
}
