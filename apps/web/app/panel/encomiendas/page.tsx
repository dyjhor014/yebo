import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ShipmentsSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Encomiendas · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <ShipmentsSection />
    </Suspense>
  );
}
