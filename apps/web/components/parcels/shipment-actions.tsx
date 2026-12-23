'use client';

import {
  AuthorizePickupRequestSchema,
  CancelShipmentRequestSchema,
  ChangePickupRequestSchema,
  PARTY_PII_FIELDS,
  PICKUP_MAX_PEOPLE,
  PartyDocumentSchema,
  ResetPinRequestSchema,
  ReturnRequestSchema,
  type PartyRole,
  type PickupOptions,
  type RevealPartyRequest,
  type RevealPartyResponse,
  type Shipment,
  type ShipmentAuthorization,
} from '@yebo/contracts';
import { Alert, Input, PRIMARY, SECONDARY, Select, Warning } from '@yebo/ui/form';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Check, DANGER_BUTTON } from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { deliveriesApi, shipmentsApi } from '@/lib/panel-api';
import { pinProblem } from '@/lib/shipment-draft';
import { bultos, fullName } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { DocFields, NameFields, PERSON_DOC_TYPES, PinFields, type DocDraft } from './parcel-fields';

type Done = (s: Shipment, message: string) => Promise<void>;
type Issue = { message: string; path: PropertyKey[]; code: string };
type Parsed<T> =
  | { success: true; data: T }
  | { success: false; error: { issues: { message: string; path: PropertyKey[]; code: string }[] } };

/** El motivo legible: los mensajes propios del contrato; para lo demás, qué falta. */
export function problem(issue: Issue | undefined): string {
  const field = String(issue?.path.at(-1) ?? '');
  const missing: Record<string, string> = {
    givenNames: 'Escribe los nombres',
    lastNames: 'Escribe los apellidos',
    docNumber: 'Escribe el número de documento',
  };
  if (issue?.code === 'custom' || field === 'reason') return issue?.message ?? 'Revisa los datos';
  return missing[field] ?? issue?.message ?? 'Revisa los datos';
}

/** Recuadro de una acción: el foco entra en su título, Esc vuelve y los errores se quedan dentro. */
export function Panel({
  title,
  onBack,
  onSubmit,
  submitLabel,
  danger = false,
  canSubmit = true,
  children,
}: {
  title: string;
  /** Sin él (el paso que sigue, a la vista en la ficha) no hay «Volver» ni se mueve el foco. */
  onBack?: () => void;
  onSubmit?: () => Promise<string | null>;
  submitLabel?: string;
  danger?: boolean;
  canSubmit?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (onBack) heading.current?.focus();
  }, []);
  useEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' });
  }, [error]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!onSubmit || busy || !canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      setError(await onSubmit());
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      role="group"
      aria-labelledby={id}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onBack?.();
      }}
      className="rounded-xl border-2 border-control-strong p-4"
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
        <h3 id={id} ref={heading} tabIndex={-1} className="font-bold outline-none">
          {title}
        </h3>
        {children}
        {error && (
          <div ref={alert}>
            <Alert>{error}</Alert>
          </div>
        )}
        <div className="flex flex-wrap gap-3">
          {submitLabel && canSubmit && (
            <button
              type="submit"
              className={danger ? DANGER_BUTTON : PRIMARY}
              disabled={busy}
              aria-busy={busy || undefined}
            >
              {busy ? 'Un momento…' : submitLabel}
            </button>
          )}
          {onBack && (
            <button type="button" className={SECONDARY} disabled={busy} onClick={onBack}>
              Volver
            </button>
          )}
        </div>
      </form>
    </div>
  );
}

export function Group({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-4">
      <legend className="pb-2 font-semibold">{legend}</legend>
      {children}
    </fieldset>
  );
}

const senderDoc = (s: Shipment): DocDraft => ({ docType: s.sender.docType, docNumber: '' });

/** Datos completos de una de las partes: queda registrado quién los vio, cuándo y para qué. */
export function RevealPanel({ s, onBack }: { s: Shipment; onBack: () => void }) {
  const [role, setRole] = useState<PartyRole>('RECIPIENT');
  const [fields, setFields] = useState<RevealPartyRequest['fields']>(['phone']);
  const [purpose, setPurpose] = useState<RevealPartyRequest['purpose']>('CUSTOMER_SERVICE');
  const [shown, setShown] = useState<RevealPartyResponse | null>(null);
  const party = role === 'SENDER' ? s.sender : s.recipient;
  return (
    <Panel
      title="Ver documento o teléfono"
      onBack={onBack}
      submitLabel="Ver"
      onSubmit={async () => {
        if (fields.length === 0) return 'Elige qué ver';
        setShown(await shipmentsApi.reveal(s.id, role, { fields, purpose }));
        return null;
      }}
    >
      <p className="text-sm text-ink-muted">Queda registrado quién lo vio, cuándo y para qué.</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Select
          label="De quién"
          value={role}
          onChange={(e) => {
            setShown(null);
            setRole(e.target.value as PartyRole);
          }}
        >
          <option value="RECIPIENT">Destinatario</option>
          <option value="SENDER">Remitente</option>
        </Select>
        <Select
          label="Para qué"
          value={purpose}
          onChange={(e) => setPurpose(e.target.value as RevealPartyRequest['purpose'])}
        >
          <option value="CUSTOMER_SERVICE">Atender a la persona</option>
          <option value="DATA_REQUEST">Pedido de sus datos</option>
        </Select>
      </div>
      <div className="flex flex-wrap gap-x-6">
        {PARTY_PII_FIELDS.map((f) => (
          <Check
            key={f}
            label={f === 'phone' ? 'Teléfono' : 'Documento'}
            checked={fields.includes(f)}
            onChange={(v) => {
              setShown(null);
              setFields(PARTY_PII_FIELDS.filter((x) => (x === f ? v : fields.includes(x))));
            }}
          />
        ))}
      </div>
      <div role="status">
        {shown && (
          <p className="rounded-[var(--radius-control)] bg-canvas px-4 py-3.5">
            {fullName(party)}
            {shown.docNumber && (
              <span className="block">
                Documento: <strong>{shown.docNumber}</strong>
              </span>
            )}
            {shown.phone && (
              <span className="block">
                Teléfono: <strong>{shown.phone}</strong>
              </span>
            )}
          </p>
        )}
      </div>
    </Panel>
  );
}

const EMPTY_PERSON = { docType: 'DNI' as DocDraft['docType'], docNumber: '', givenNames: '', lastNames: '' };

export function AuthorizePanel({ s, onBack, onDone }: { s: Shipment; onBack: () => void; onDone: Done }) {
  const [sender, setSender] = useState(() => senderDoc(s));
  const [person, setPerson] = useState(EMPTY_PERSON);
  const full = s.pickupAuthorizations.filter((p) => !p.revoked).length >= PICKUP_MAX_PEOPLE;
  return (
    <Panel
      title="Autorizar a otra persona a recoger"
      onBack={onBack}
      submitLabel="Autorizar"
      canSubmit={!full}
      onSubmit={async () => {
        const parsed = AuthorizePickupRequestSchema.safeParse({ sender, person });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        const next = await shipmentsApi.authorizePickup(s.id, parsed.data);
        await onDone(next, `${fullName(parsed.data.person)} ya puede recoger.`);
        return null;
      }}
    >
      <p className="text-sm text-ink-muted">
        El remitente se identifica con su documento. Hasta {PICKUP_MAX_PEOPLE} personas; se pueden quitar.
      </p>
      {full ? (
        <Warning>Ya hay {PICKUP_MAX_PEOPLE} personas autorizadas: quita una antes.</Warning>
      ) : (
        <>
          <Group legend="Remitente">
            <DocFields value={sender} onChange={setSender} />
          </Group>
          <Group legend="Quién podrá recoger">
            <DocFields
              value={person}
              types={PERSON_DOC_TYPES}
              onChange={(doc) => setPerson((p) => ({ ...p, ...doc }))}
            />
            <NameFields
              givenNames={person.givenNames}
              lastNames={person.lastNames}
              onChange={(v) => setPerson((p) => ({ ...p, ...v }))}
            />
          </Group>
        </>
      )}
    </Panel>
  );
}

export function RevokePanel({
  s,
  authorizationId,
  onBack,
  onDone,
}: {
  s: Shipment;
  authorizationId: string;
  onBack: () => void;
  onDone: Done;
}) {
  const [sender, setSender] = useState(() => senderDoc(s));
  const person = s.pickupAuthorizations.find((p) => p.id === authorizationId);
  const name = person ? fullName(person) : '';
  return (
    <Panel
      title={`¿Quitar a ${name}?`}
      onBack={onBack}
      submitLabel="Quitar"
      danger
      onSubmit={async () => {
        const parsed = PartyDocumentSchema.safeParse(sender);
        if (!parsed.success) return problem(parsed.error.issues[0]);
        const next = await shipmentsApi.revokePickup(s.id, authorizationId, parsed.data);
        await onDone(next, `${name} ya no puede recoger.`);
        return null;
      }}
    >
      <p className="text-sm text-ink-muted">Solo el remitente, con su documento.</p>
      <Group legend="Remitente">
        <DocFields value={sender} onChange={setSender} />
      </Group>
    </Panel>
  );
}

const approvedUntil = (a: ShipmentAuthorization): number =>
  Math.max(0, ...a.approvals.map((p) => Date.parse(p.expiresAt)));

/** Cambiar la clave. Con cuatro ojos: pedir, esperar la aprobación de otra persona y entonces escribirla. */
export function KeyPanel({
  s,
  fourEyes,
  onBack,
  onDone,
}: {
  s: Shipment;
  fourEyes: boolean;
  onBack: () => void;
  onDone: Done;
}) {
  const { can } = usePanel();
  const [sender, setSender] = useState(() => senderDoc(s));
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [reason, setReason] = useState('');
  const [asked, setAsked] = useState<ShipmentAuthorization | null>(null);
  const [checked, setChecked] = useState(!fourEyes);

  const check = async () => {
    const { authorizations } = await shipmentsApi.authorizations();
    const mine = authorizations.filter((a) => a.shipmentId === s.id && a.kind === 'PIN_RESET');
    // El aprobado, si hay; si no, el pedido más reciente.
    setAsked(mine.find((a) => approvedUntil(a) > Date.now()) ?? mine[0] ?? null);
  };
  // Un pedido anterior (otra pestaña u otra persona del mostrador) se retoma.
  useEffect(() => {
    if (!fourEyes) return;
    check()
      .catch(() => undefined)
      .finally(() => setChecked(true));
    // Solo al abrir.
  }, []);

  const approved = asked !== null && approvedUntil(asked) > Date.now();
  const allowed = fourEyes || can('shipments.pin.reset');
  const writing = !fourEyes || approved;

  const submit = async (): Promise<string | null> => {
    if (!writing && asked === null) {
      if (reason.trim().length < 3) return 'Indica el motivo';
      setAsked(await shipmentsApi.requestPinReset(s.id, reason.trim()));
      return null;
    }
    if (!writing) {
      await check();
      return null;
    }
    const bad = pinProblem(pin, again);
    if (bad) return bad;
    const parsed: Parsed<Parameters<typeof shipmentsApi.resetPin>[1]> = ResetPinRequestSchema.safeParse({
      sender,
      pin,
      reason: reason.trim() || asked?.reason,
      authorizationId: fourEyes ? (asked?.id ?? null) : null,
    });
    if (!parsed.success) return problem(parsed.error.issues[0]);
    const next = await shipmentsApi.resetPin(s.id, parsed.data);
    setPin('');
    setAgain('');
    await onDone(next, 'Clave cambiada. La anterior ya no vale.');
    return null;
  };

  return (
    <Panel
      title="Cambiar la clave de entrega"
      onBack={onBack}
      submitLabel={writing ? 'Cambiar la clave' : asked ? 'Comprobar la aprobación' : 'Pedir aprobación'}
      canSubmit={allowed && checked}
      onSubmit={submit}
    >
      <p className="text-sm text-ink-muted">
        Solo el remitente, con su documento. La clave anterior deja de valer y los intentos empiezan de cero.
      </p>
      {!allowed && <Warning>Tu acceso no permite cambiar la clave: pídelo a quien sí puede.</Warning>}
      {fourEyes && (
        <div role="status">
          {!asked ? (
            <Warning>
              Esta empresa pide que otra persona lo apruebe: pídelo primero y espera su aprobación. Vale 15
              minutos.
            </Warning>
          ) : approved ? (
            <p className="rounded-[var(--radius-control)] bg-action/20 px-3.5 py-3 text-sm">
              Aprobado. Que el remitente escriba su clave nueva.
            </p>
          ) : (
            <Warning>
              {asked.approvals.length > 0
                ? 'La aprobación venció: pide que la aprueben otra vez.'
                : 'Pedido. Falta que otra persona lo apruebe.'}{' '}
              Motivo: {asked.reason}
            </Warning>
          )}
        </div>
      )}
      {allowed && writing && (
        <>
          <Group legend="Remitente">
            <DocFields value={sender} onChange={setSender} />
          </Group>
          <PinFields
            label="Clave nueva (4 dígitos)"
            pin={pin}
            again={again}
            onChange={(v) => {
              if (v.pin !== undefined) setPin(v.pin);
              if (v.again !== undefined) setAgain(v.again);
            }}
          />
        </>
      )}
      {allowed && checked && (writing ? !asked : asked === null) && (
        <Reason value={reason} onChange={setReason} />
      )}
    </Panel>
  );
}

export function Reason({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <Input
      label="Motivo"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      required
      minLength={3}
      maxLength={300}
      autoComplete="off"
    />
  );
}

/** Al remitente en persona; si es una empresa, a quien la representa. */
export function ReturnPanel({ s, onBack, onDone }: { s: Shipment; onBack: () => void; onDone: Done }) {
  const company = s.sender.docType === 'RUC';
  const [sender, setSender] = useState(() => senderDoc(s));
  const [person, setPerson] = useState({
    ...EMPTY_PERSON,
    ...(!company && { givenNames: s.sender.givenNames, lastNames: s.sender.lastNames ?? '' }),
  });
  const [reason, setReason] = useState('');
  const pending = s.packages.filter((p) => p.status === 'STORED');
  const place = pending[0]?.warehouse?.name;
  return (
    <Panel
      title="Devolver al remitente"
      onBack={onBack}
      submitLabel={`Devolver ${bultos(pending.length)}`}
      danger
      onSubmit={async () => {
        const parsed = ReturnRequestSchema.safeParse({
          sender,
          receiver: company ? person : { ...person, ...sender },
          reason,
        });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        await onDone(
          await shipmentsApi.returnToSender(s.id, parsed.data),
          'Encomienda devuelta al remitente.',
        );
        return null;
      }}
    >
      <p className="text-sm">
        {pending.length === 1 ? 'El bulto está' : `Los ${pending.length} bultos están juntos`} en {place}.
      </p>
      <Warning>
        La devolución no cobra lo pendiente ni devuelve lo pagado, y deja sin efecto la clave.
      </Warning>
      <Group legend={company ? 'Remitente (empresa)' : 'Remitente, en persona'}>
        <DocFields value={sender} onChange={setSender} types={company ? ['RUC'] : PERSON_DOC_TYPES} />
        {!company && (
          <NameFields
            givenNames={person.givenNames}
            lastNames={person.lastNames}
            onChange={(v) => setPerson((p) => ({ ...p, ...v }))}
          />
        )}
      </Group>
      {company && (
        <Group legend="Quién la recibe por la empresa">
          <DocFields
            value={person}
            types={PERSON_DOC_TYPES}
            onChange={(doc) => setPerson((p) => ({ ...p, ...doc }))}
          />
          <NameFields
            givenNames={person.givenNames}
            lastNames={person.lastNames}
            onChange={(v) => setPerson((p) => ({ ...p, ...v }))}
          />
        </Group>
      )}
      <Reason value={reason} onChange={setReason} />
    </Panel>
  );
}

export function CancelPanel({ s, onBack, onDone }: { s: Shipment; onBack: () => void; onDone: Done }) {
  const [reason, setReason] = useState('');
  return (
    <Panel
      title="Anular la recepción"
      onBack={onBack}
      submitLabel="Anular recepción"
      danger
      onSubmit={async () => {
        const parsed = CancelShipmentRequestSchema.safeParse({ reason });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        await onDone(await shipmentsApi.cancel(s.id, parsed.data.reason), 'Recepción anulada.');
        return null;
      }}
    >
      <p className="text-sm">Solo si se recibió por error y no ha salido de {s.origin.name}.</p>
      <Warning>
        {s.sale
          ? `Anula su venta${s.keyStatus ? ' y su clave' : ''}. Los S/ ${s.total} pagados no se devuelven desde aquí.`
          : `No se cobró nada.${s.keyStatus ? ' Su clave queda sin efecto.' : ''}`}
      </Warning>
      <Reason value={reason} onChange={setReason} />
    </Panel>
  );
}

/** Una nota informativa (turquesa), sin urgencia. */
export function Info({ children }: { children: ReactNode }) {
  return (
    <p role="note" className="rounded-[var(--radius-control)] bg-action/15 px-3.5 py-3 text-sm leading-5">
      {children}
    </p>
  );
}

/**
 * Cambiar la sucursal de recojo (9.4c; maqueta 9.6d): a otra del mismo distrito que reciba encomiendas. El precio, la
 * clave y quién puede recoger no cambian; las etiquetas impresas dicen la sucursal de antes.
 */
export function PickupPanel({ s, onBack, onDone }: { s: Shipment; onBack: () => void; onDone: Done }) {
  const [options, setOptions] = useState<PickupOptions | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [branchId, setBranchId] = useState('');
  const [reason, setReason] = useState('');
  useEffect(() => {
    let active = true;
    deliveriesApi
      .pickupOptions(s.id)
      .then((o) => {
        if (!active) return;
        setOptions(o);
        setBranchId(o.branches[0]?.id ?? '');
      })
      .catch((e: unknown) => active && setLoadError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [s.id]);
  const labels =
    s.packages.length === 1
      ? 'La etiqueta impresa dice'
      : `Las ${s.packages.length} etiquetas impresas dicen`;
  const none = options !== null && (options.closedReason !== null || options.branches.length === 0);
  return (
    <Panel
      title="Cambiar la sucursal de recojo"
      onBack={onBack}
      submitLabel="Cambiar sucursal"
      canSubmit={options !== null && !none}
      onSubmit={async () => {
        const parsed = ChangePickupRequestSchema.safeParse({ branchId, reason });
        if (!parsed.success) return problem(parsed.error.issues[0]);
        const next = await deliveriesApi.changePickup(s.id, parsed.data);
        await onDone(
          next,
          `Ahora se recoge en ${next.destination.name}, ${next.destination.locationName}. Reimprime ${s.packages.length === 1 ? 'la etiqueta' : `las ${s.packages.length} etiquetas`}.`,
        );
        return null;
      }}
    >
      {loadError && <Alert>{loadError}</Alert>}
      {!options && !loadError && <p className="text-sm text-ink-muted">Buscando sucursales…</p>}
      {options?.closedReason && <p className="text-sm">{options.closedReason}: ya no se cambia.</p>}
      {options && !options.closedReason && (
        <>
          <p className="text-sm">
            Hoy se recoge en {s.destination.name}, {s.destination.locationName}. Solo a otra sucursal del
            mismo distrito que reciba encomiendas.
          </p>
          {options.branches.length === 0 ? (
            <p className="text-sm font-semibold">
              No hay otra sucursal en {s.destination.locationName} que reciba encomiendas.
            </p>
          ) : (
            <>
              <Select label="Nueva sucursal" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
                {options.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} · {b.locationName}
                  </option>
                ))}
              </Select>
              <Reason value={reason} onChange={setReason} />
              <Info>
                El precio, la clave y quién puede recoger no cambian. Al llegar a {s.destination.locationName}
                , los bultos se trasladan a la sucursal nueva antes de entregarse.
              </Info>
              <Warning>
                {labels} «{s.destination.name}»: {s.packages.length === 1 ? 'reimprímela' : 'reimprímelas'} al
                cambiarla.
              </Warning>
            </>
          )}
        </>
      )}
    </Panel>
  );
}
