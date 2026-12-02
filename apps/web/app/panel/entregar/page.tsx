import type { Metadata } from 'next';
import { Suspense } from 'react';
import { DeliverSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Entregar · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <DeliverSection />
    </Suspense>
  );
}
