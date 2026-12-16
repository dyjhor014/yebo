import type { Metadata } from 'next';
import { Suspense } from 'react';
import { CargoLoadingSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Cargar y descargar · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <CargoLoadingSection />
    </Suspense>
  );
}
