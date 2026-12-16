import type { Metadata } from 'next';
import { Suspense } from 'react';
import { AssignSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Asignar a un viaje · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <AssignSection />
    </Suspense>
  );
}
