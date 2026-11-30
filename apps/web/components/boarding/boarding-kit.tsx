'use client';

import type { BoardingPassenger, Luggage } from '@yebo/contracts';
import { Dialog } from '@yebo/ui/dialog';
import { Alert, Input, PRIMARY, SECONDARY, Textarea } from '@yebo/ui/form';
import { useState, type FormEvent } from 'react';
import { isoToLocal } from '@/components/equipment/equipment-kit';
import { Chip, type ChipTone } from '@/components/panel/kit';
import { fmtLocal } from '@/components/trips/trip-kit';
import { infantText, luggageText, parseLuggage, situationOf, type Situation } from '@/lib/boarding-draft';
import { errorMessage } from '@/lib/site-api';
import { docShort } from '@/lib/ticket-format';

/** Piezas comunes del embarque en el escritorio y en el celular (8.6c). */

export const fmtInstant = (iso: string): string => fmtLocal(isoToLocal(iso));
export const fmtTime = (iso: string): string => isoToLocal(iso).slice(11, 16);

const SITUATION: Record<Situation, { label: string; tone: ChipTone }> = {
  pending: { label: 'Por embarcar', tone: 'none' },
  boarded: { label: 'Embarcó', tone: 'ok' },
  denied: { label: 'Denegado', tone: 'bad' },
  noShow: { label: 'No presentado', tone: 'warn' },
};

/** La situación y su detalle: a qué hora y con qué equipaje, o por qué se denegó. */
export function SituationText({ p }: { p: BoardingPassenger }) {
  const s = situationOf(p);
  const detail =
    s === 'boarded' && p.lastEvent
      ? `${fmtTime(p.lastEvent.at)} · ${luggageText(p.luggage)}`
      : s === 'denied'
        ? p.lastEvent?.reason
        : null;
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Chip tone={SITUATION[s].tone}>{SITUATION[s].label}</Chip>
      {detail && <span className="text-sm [overflow-wrap:anywhere]">{detail}</span>}
    </span>
  );
}

/** «DNI ****8912 · con Mateo, 1 año · menor, con autorización». */
export function passengerNotes(p: BoardingPassenger): string {
  return [
    `${docShort(p.docType)} ${p.docNumberMasked}`,
    p.infant && `con ${infantText(p.infant)}, en brazos`,
    p.minor && minorNote(p.minor),
  ]
    .filter(Boolean)
    .join(' · ');
}

export function minorNote(m: NonNullable<BoardingPassenger['minor']>): string {
  const who = m.companionName ? `menor, viaja con ${m.companionName}` : 'menor';
  if (!m.authorization) return who;
  const kind = m.authorization.kind === 'NOTARIAL' ? 'notarial' : 'judicial';
  return `${who}, autorización ${kind} ${m.authorization.number}`;
}

/** Equipaje al embarcar (P10): piezas y peso, sin cobro. */
export function useLuggage() {
  const [pieces, setPieces] = useState('');
  const [weight, setWeight] = useState('');
  const [error, setError] = useState<string | null>(null);
  const read = (): Luggage | null => {
    const parsed = parseLuggage(pieces, weight);
    if ('error' in parsed) {
      setError(parsed.error);
      return null;
    }
    setError(null);
    return parsed;
  };
  const fields = (
    <fieldset className="rounded-xl border border-divider bg-raised px-4 pt-1 pb-4">
      <legend className="px-1.5 text-[0.9375rem] font-bold">Equipaje</legend>
      <div className="grid grid-cols-2 gap-3">
        <Input
          label="Piezas"
          inputMode="numeric"
          value={pieces}
          onChange={(e) => setPieces(e.target.value)}
          autoComplete="off"
          placeholder="0"
        />
        <Input
          label="Peso (kg)"
          inputMode="decimal"
          value={weight}
          onChange={(e) => setWeight(e.target.value)}
          autoComplete="off"
        />
      </div>
      {error && (
        <p role="alert" className="pt-2 text-sm text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
  return { fields, read };
}

/** Embarcar desde la lista: confirma a quién y pide su equipaje. */
export function BoardDialog({
  p,
  onBoard,
  onClose,
}: {
  p: BoardingPassenger;
  onBoard: (luggage: Luggage) => Promise<void>;
  onClose: () => void;
}) {
  const { fields, read } = useLuggage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const luggage = read();
    if (!luggage) return;
    setBusy(true);
    setError(null);
    try {
      await onBoard(luggage);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={`Embarcar a ${p.givenNames}`}
      description={`${p.place} · baja en ${p.destination} · ${passengerNotes(p)}`}
      onRequestClose={onClose}
    >
      <form className="flex flex-col gap-4" noValidate onSubmit={(e) => void submit(e)}>
        {error && <Alert>{error}</Alert>}
        {fields}
        <div className="flex flex-wrap justify-end gap-3">
          <button type="button" className={SECONDARY} onClick={onClose}>
            Volver
          </button>
          <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
            {busy ? 'Embarcando…' : 'Embarcar'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Motivo de una denegación o de deshacer un embarque. Queda en el historial. */
export function ReasonForm({
  label,
  action,
  onSubmit,
  onCancel,
}: {
  label: string;
  action: string;
  onSubmit: (reason: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (reason.trim().length < 3) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setBusy(true);
    setError(null);
    try {
      await onSubmit(reason.trim());
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <form className="flex flex-col gap-4" noValidate onSubmit={(e) => void submit(e)}>
      {error && <Alert>{error}</Alert>}
      <Textarea
        label={label}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={300}
        error={invalid ? 'Escribe el motivo (3 caracteres o más)' : undefined}
        hint="Queda en el historial del viaje."
        autoFocus
      />
      <div className="flex flex-wrap justify-end gap-3">
        <button type="button" className={SECONDARY} onClick={onCancel}>
          Volver
        </button>
        <button
          type="submit"
          className={`${SECONDARY} border-danger text-danger`}
          disabled={busy}
          aria-busy={busy || undefined}
        >
          {busy ? 'Guardando…' : action}
        </button>
      </div>
    </form>
  );
}
