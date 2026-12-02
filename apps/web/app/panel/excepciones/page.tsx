import type { Metadata } from 'next';
import { Suspense } from 'react';
import { ExceptionsSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Excepciones · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <ExceptionsSection />
    </Suspense>
  );
}
