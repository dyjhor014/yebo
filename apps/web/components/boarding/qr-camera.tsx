'use client';

import { useEffect, useRef, useState } from 'react';
import { SCAN_EVERY_MS, SCAN_SIDE, readQr, repeatFilter } from '@/lib/qr-scan';

type State = 'starting' | 'on' | 'denied' | 'missing';

/**
 * Cámara trasera y lectura del QR (8.6c). La imagen se analiza en el equipo y no se envía. Sigue encendida mientras se
 * atiende a un pasajero (`paused`): volver a escanear es inmediato.
 */
export function QrCamera({
  paused,
  onText,
  what = 'al QR del boleto',
  fallback = 'busca al pasajero por su documento',
  frame = 'el QR',
  prompt,
}: {
  paused: boolean;
  onText: (text: string) => void;
  /** A qué se apunta («al QR del boleto») y qué hacer si no hay cámara. */
  what?: string;
  fallback?: string;
  /** Lo que enmarca la vista («la etiqueta»). */
  frame?: string;
  /** La indicación completa, si no es «Apunta {what}. Se lee solo.». */
  prompt?: string;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<State>('starting');
  const [attempt, setAttempt] = useState(0);
  // El ciclo de lectura usa siempre lo último sin reiniciar la cámara.
  const live = useRef({ paused, onText });
  useEffect(() => {
    live.current = { paused, onText };
  }, [paused, onText]);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const repeated = repeatFilter();
    const canvas = document.createElement('canvas');
    canvas.width = SCAN_SIDE;
    canvas.height = SCAN_SIDE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const tick = () => {
      if (stopped) return;
      const v = video.current;
      if (v && ctx && !live.current.paused && v.readyState >= 2 && v.videoWidth > 0) {
        // El cuadrado del centro, que es lo que se ve en pantalla.
        const side = Math.min(v.videoWidth, v.videoHeight);
        ctx.drawImage(
          v,
          (v.videoWidth - side) / 2,
          (v.videoHeight - side) / 2,
          side,
          side,
          0,
          0,
          SCAN_SIDE,
          SCAN_SIDE,
        );
        const text = readQr(ctx.getImageData(0, 0, SCAN_SIDE, SCAN_SIDE));
        if (text !== null && !repeated(text)) live.current.onText(text);
      }
      timer = setTimeout(tick, SCAN_EVERY_MS);
    };
    const start = async () => {
      setState('starting');
      // Sin HTTPS el navegador no ofrece la cámara.
      if (!navigator.mediaDevices?.getUserMedia) return setState('missing');
      try {
        const got = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 1280 } },
          audio: false,
        });
        if (stopped) return got.getTracks().forEach((t) => t.stop());
        stream = got;
        // Otra aplicación o el sistema pueden quitarla: se ofrece encenderla de nuevo.
        got.getVideoTracks()[0]?.addEventListener('ended', () => !stopped && setState('missing'));
        if (video.current) {
          video.current.srcObject = got;
          await video.current.play();
        }
        if (stopped) return;
        setState('on');
        tick();
      } catch (e) {
        if (stopped) return;
        const name = e instanceof DOMException ? e.name : '';
        setState(name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'missing');
      }
    };
    void start();
    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [attempt]);

  const failed = state === 'denied' || state === 'missing';
  return (
    <div hidden={paused} className="flex flex-col gap-3">
      <div
        role="img"
        aria-label={state === 'on' ? `Vista de la cámara con el marco para ${frame}` : 'Cámara apagada'}
        className="relative mx-auto aspect-square w-full max-w-[26rem] overflow-hidden rounded-2xl bg-rail-track"
      >
        <video
          ref={video}
          muted
          playsInline
          className={`size-full object-cover ${state === 'on' ? '' : 'invisible'}`}
        />
        <svg
          viewBox="0 0 100 100"
          fill="none"
          strokeWidth="3"
          strokeLinecap="round"
          aria-hidden="true"
          className="absolute inset-[14%] stroke-rail-highlight"
        >
          <path d="M4 26V4h22M74 4h22v22M96 74v22H74M26 96H4V74" />
        </svg>
      </div>
      {failed ? (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-xl bg-warning-surface p-4 text-[0.9375rem] text-warning"
        >
          <p>
            {state === 'denied'
              ? `El navegador no tiene permiso para usar la cámara. Actívalo en los ajustes del sitio o ${fallback}.`
              : `No se pudo abrir la cámara de este equipo. ${fallback.charAt(0).toUpperCase()}${fallback.slice(1)}.`}
          </p>
          <button
            type="button"
            className="min-h-11 self-start font-semibold underline underline-offset-4"
            onClick={() => setAttempt((n) => n + 1)}
          >
            Intentar otra vez
          </button>
        </div>
      ) : (
        <p role="status" className="text-center text-[0.9375rem]">
          {state === 'on' ? (prompt ?? `Apunta ${what}. Se lee solo.`) : 'Encendiendo la cámara…'}
        </p>
      )}
    </div>
  );
}
