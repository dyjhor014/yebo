import type { Metadata } from 'next';
import { Suspense } from 'react';
import { BookingsSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Reservas y boletos · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return (
    <Suspense>
      <BookingsSection />
    </Suspense>
  );
}
