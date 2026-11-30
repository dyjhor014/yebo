import type { Metadata } from 'next';
import { BoardingTripSection } from '@/components/panel/sections';

export const metadata: Metadata = { title: 'Embarque · Panel · YEBO', robots: { index: false } };

export default function Page() {
  return <BoardingTripSection />;
}
