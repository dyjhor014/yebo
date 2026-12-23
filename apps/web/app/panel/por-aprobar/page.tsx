import type { Metadata } from 'next';
import { ApprovalsSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Carga por aprobar · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return <ApprovalsSection />;
}
