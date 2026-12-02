import type { Metadata } from 'next';
import { Suspense } from 'react';
import { DeparturesSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Salidas · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <DeparturesSection />
    </Suspense>
  );
}
