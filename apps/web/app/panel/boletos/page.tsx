import type { Metadata } from 'next';
import { Suspense } from 'react';
import { TicketsSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Boletos · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <TicketsSection />
    </Suspense>
  );
}
