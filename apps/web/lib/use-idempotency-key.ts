'use client';

import { useCallback, useRef } from 'react';
import { newIdempotencyKey } from './sale-draft';

/** La clave se conserva mientras la petición sea la misma: un reintento no reserva ni cobra dos veces. */
export function useIdempotencyKey() {
  const last = useRef<{ body: string; key: string } | null>(null);
  return useCallback((body: unknown) => {
    const text = JSON.stringify(body);
    if (last.current?.body !== text) last.current = { body: text, key: newIdempotencyKey() };
    return last.current.key;
  }, []);
}
