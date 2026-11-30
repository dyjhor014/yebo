import type { Metadata } from 'next';
import { Suspense } from 'react';
import { BoardingScanSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Escanear boletos · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <BoardingScanSection />
    </Suspense>
  );
}
