'use client';

import {
  PARTY_DOC_TYPES,
  PARTY_DOC_TYPE_NAME,
  SALE_MAX_PAYMENTS,
  type PartyDocType,
  type PaymentMode,
} from '@yebo/contracts';
import { INPUT, Input, SECONDARY, Select } from '@yebo/ui/form';
import { useId } from 'react';
import { PAY_OPTIONS, cents, paidCents, soles, type PayOption, type PaymentDraft } from '@/lib/sale-draft';
import { newPayment, type PartyDraft } from '@/lib/shipment-draft';

/** Campos que comparten recibir y la ficha de una encomienda (Fase 9.6b) y los pedidos de carga (10.5a). */
export const FIELDSET = 'flex min-w-0 flex-col gap-4 rounded-xl border border-divider p-4';
export const LEGEND = 'px-2 font-bold';

export type DocDraft = { docType: PartyDocType; docNumber: string };
export const PERSON_DOC_TYPES = PARTY_DOC_TYPES.filter((t) => t !== 'RUC');

/** Tipo y número de documento. `types`: sin RUC para quien se presenta en persona. */
export function DocFields({
  value,
  onChange,
  types = PARTY_DOC_TYPES,
}: {
  value: DocDraft;
  onChange: (v: DocDraft) => void;
  types?: readonly PartyDocType[];
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Select
        label="Documento"
        value={value.docType}
        onChange={(e) => onChange({ ...value, docType: e.target.value as PartyDocType })}
      >
        {types.map((t) => (
          <option key={t} value={t}>
            {PARTY_DOC_TYPE_NAME[t]}
          </option>
        ))}
      </Select>
      <Input
        label="Número"
        value={value.docNumber}
        onChange={(e) => onChange({ ...value, docNumber: e.target.value })}
        inputMode={value.docType === 'DNI' || value.docType === 'RUC' ? 'numeric' : 'text'}
        required
        maxLength={40}
        autoComplete="off"
        spellCheck={false}
      />
    </div>
  );
}

export function NameFields({
  givenNames,
  lastNames,
  onChange,
}: {
  givenNames: string;
  lastNames: string;
  onChange: (v: { givenNames?: string; lastNames?: string }) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Input
        label="Nombres"
        value={givenNames}
        onChange={(e) => onChange({ givenNames: e.target.value })}
        required
        maxLength={80}
        autoComplete="off"
      />
      <Input
        label="Apellidos"
        value={lastNames}
        onChange={(e) => onChange({ lastNames: e.target.value })}
        required
        maxLength={80}
        autoComplete="off"
      />
    </div>
  );
}

/**
 * La clave, dos veces y oculta. No es un campo de contraseña: el navegador ofrecería guardarla (es del remitente, no de
 * quien atiende).
 */
export function PinFields({
  pin,
  again,
  label,
  onChange,
}: {
  pin: string;
  again: string;
  label: string;
  onChange: (v: { pin?: string; again?: string }) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <PinInput label={label} value={pin} onChange={(v) => onChange({ pin: v })} />
      <PinInput label="Repite la clave" value={again} onChange={(v) => onChange({ again: v })} />
    </div>
  );
}

export function PinInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        type="text"
        inputMode="numeric"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))}
        required
        autoComplete="off"
        spellCheck={false}
        data-1p-ignore
        data-lpignore="true"
        className={`${INPUT} tracking-[0.3em] [-webkit-text-security:disc]`}
      />
    </div>
  );
}

/** Pagos que cubren `total` (céntimos): efectivo, billeteras, tarjeta o transferencia. */
export function PaymentFields({
  payments,
  total,
  onChange,
}: {
  payments: PaymentDraft[];
  total: number;
  onChange: (p: PaymentDraft[]) => void;
}) {
  const paid = paidCents(payments);
  const set = (i: number, patch: Partial<PaymentDraft>) =>
    onChange(payments.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  return (
    <div className="flex flex-col gap-3">
      {payments.map((p, i) => (
        <div
          key={i}
          role="group"
          aria-label={`Pago ${i + 1}`}
          className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_1fr_auto]"
        >
          <Select
            label="Medio"
            value={p.option}
            onChange={(e) => set(i, { option: e.target.value as PayOption })}
          >
            {PAY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          <Input
            label="Monto (S/)"
            inputMode="decimal"
            value={p.amount}
            onChange={(e) => set(i, { amount: e.target.value })}
            required
            autoComplete="off"
          />
          {p.option === 'CASH' ? (
            <p className="pb-3 text-sm text-ink-muted">El monto exacto, sin referencia.</p>
          ) : (
            <Input
              label="N.º de operación"
              value={p.reference}
              onChange={(e) => set(i, { reference: e.target.value })}
              required
              maxLength={100}
              autoComplete="off"
            />
          )}
          {payments.length > 1 && (
            <button
              type="button"
              className={SECONDARY}
              aria-label={`Quitar el pago ${i + 1}`}
              onClick={() => onChange(payments.filter((_, j) => j !== i))}
            >
              Quitar
            </button>
          )}
        </div>
      ))}
      {payments.length < SALE_MAX_PAYMENTS && (
        <button
          type="button"
          className={`${SECONDARY} self-start`}
          onClick={() =>
            onChange([
              ...payments,
              {
                ...newPayment(paid !== null && paid < total ? ((total - paid) / 100).toFixed(2) : ''),
                option: 'YAPE',
              },
            ])
          }
        >
          Agregar otro medio
        </button>
      )}
      <p role="status" className="font-bold">
        Cubierto: {paid === null ? 'incompleto' : soles(paid)} de {soles(total)}
        {paid === total && cents(payments[0]?.amount ?? '') !== null ? ', completo' : ''}
      </p>
    </div>
  );
}

/** Remitente, destinatario o consignatario: con RUC, la razón social. */
export function PartyFields({
  legend,
  p,
  onChange,
}: {
  legend: string;
  p: PartyDraft;
  onChange: (p: PartyDraft) => void;
}) {
  return (
    <fieldset className={FIELDSET}>
      <legend className={LEGEND}>{legend}</legend>
      <DocFields value={p} onChange={(doc) => onChange({ ...p, ...doc })} />
      {p.docType === 'RUC' ? (
        <Input
          label="Razón social"
          value={p.givenNames}
          onChange={(e) => onChange({ ...p, givenNames: e.target.value })}
          required
          maxLength={80}
          autoComplete="off"
        />
      ) : (
        <NameFields
          givenNames={p.givenNames}
          lastNames={p.lastNames}
          onChange={(names) => onChange({ ...p, ...names })}
        />
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          label="Teléfono"
          type="tel"
          value={p.phone}
          onChange={(e) => onChange({ ...p, phone: e.target.value })}
          required
          maxLength={25}
          autoComplete="off"
        />
      </div>
    </fieldset>
  );
}

/** Quién paga, si la empresa admite el pago en destino. */
export function PayerFields({
  mode,
  recipient = 'destinatario',
  onChange,
}: {
  mode: PaymentMode;
  recipient?: string;
  onChange: (mode: PaymentMode) => void;
}) {
  return (
    <fieldset className="flex flex-col">
      <legend className="text-sm font-medium">Quién paga</legend>
      {(
        [
          ['ORIGIN', 'El remitente, ahora', 'Pago completo'],
          ['DESTINATION', `El ${recipient}, al recoger`, 'No se entrega sin cobrar'],
        ] as const
      ).map(([value, label, hint]) => (
        <label key={value} className="flex min-h-11 cursor-pointer items-center gap-3 py-1.5">
          <input
            type="radio"
            name="payer"
            className="size-5 shrink-0"
            checked={mode === value}
            onChange={() => onChange(value)}
          />
          <span className="flex flex-col">
            <span className="text-[0.9375rem]">{label}</span>
            <span className="text-sm text-ink-muted">{hint}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
