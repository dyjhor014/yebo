'use client';

import {
  CollectRequestSchema,
  DeliverRequestSchema,
  EVIDENCE_LABELS,
  EXCEPTIONAL_REASONS,
  ExceptionalDeliverRequestSchema,
  ExceptionalRequestSchema,
  ShipmentsQuerySchema,
  type DeliveryDesk,
  type EvidenceKind,
  type ExceptionalReason,
  type Shipment,
  type ShipmentAuthorization,
  type ShipmentSummary,
  type ShipmentsQuery,
} from '@yebo/contracts';
import {
  Alert,
  Input,
  PRIMARY,
  SECONDARY,
  ScrollRegion,
  Select,
  Success,
  Textarea,
  Warning,
} from '@yebo/ui/form';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  CARD,
  CARD_TITLE,
  Chip,
  Empty,
  Loading,
  PAGE_BODY,
  PageHeader,
  useLoad,
} from '@/components/panel/kit';
import { AuthRequestError } from '@/lib/auth-client';
import { deliveriesApi, shipmentsApi } from '@/lib/panel-api';
import { shrinkPhoto } from '@/lib/photo';
import { cents, paidCents, paymentInput, soles, type PaymentDraft } from '@/lib/sale-draft';
import { kg, newPayment } from '@/lib/shipment-draft';
import {
  EXCEPTIONAL_REASON,
  SHIPMENT_STATUS,
  bultos,
  docName,
  fullName,
  paysText,
  searchCode,
  when,
} from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { useIdempotencyKey } from '@/lib/use-idempotency-key';
import {
  DocFields,
  NameFields,
  PERSON_DOC_TYPES,
  PaymentFields,
  PinInput,
  type DocDraft,
} from './parcel-fields';
import { Info, KeyPanel } from './shipment-actions';
import { ScanDialog } from './shipments-view';

type Rules = DeliveryDesk['rules'];
type Person = DocDraft & { givenNames: string; lastNames: string };
const NO_PERSON: Person = { docType: 'DNI', docNumber: '', givenNames: '', lastNames: '' };

/** Entregar (Fase 9.6d, maqueta aprobada): buscar, cobrar si falta, la clave o el pedido sin clave, y entregar. */
export function DeliverView() {
  const asked = useSearchParams().get('encomienda');
  const { data: desk, error: deskError } = useLoad(deliveriesApi.desk);
  const [branchId, setBranchId] = useState('');
  const [selected, setSelected] = useState<string | null>(asked);
  const [ready, setReady] = useState<ShipmentSummary[] | null>(null);
  const [found, setFound] = useState<ShipmentSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);
  const [code, setCode] = useState('');
  const [doc, setDoc] = useState<DocDraft>({ docType: 'DNI', docNumber: '' });
  const branch = desk?.branches.find((b) => b.id === branchId) ?? null;

  useEffect(() => {
    if (desk && !branchId && desk.branches[0]) setBranchId(desk.branches[0].id);
  }, [desk, branchId]);
  const loadReady = useCallback(async () => {
    if (!branchId) return;
    try {
      setReady(
        (await shipmentsApi.list({ destinationBranchId: branchId, status: 'READY_FOR_PICKUP' })).shipments,
      );
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [branchId]);
  useEffect(() => {
    setReady(null);
    void loadReady();
  }, [loadReady]);

  const search = async (q: ShipmentsQuery) => {
    setError(null);
    try {
      const { shipments } = await shipmentsApi.list(q);
      setFound(shipments);
      if (q.code && shipments.length === 1 && shipments[0]) setSelected(shipments[0].id);
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const byCode = code.trim() === '' ? undefined : searchCode(code);
    if (byCode === null)
      return setError('Ese código no es válido: revisa que esté completo (YE-XXXXX-XXXXX)');
    if (byCode === undefined && doc.docNumber.trim() === '')
      return setError('Escribe el código o el documento');
    const parsed = ShipmentsQuerySchema.safeParse(
      byCode ? { code: byCode } : { docType: doc.docType, docNumber: doc.docNumber },
    );
    if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? 'Revisa la búsqueda');
    void search(parsed.data);
  };
  const next = () => {
    setSelected(null);
    setFound(null);
    setCode('');
    setDoc({ docType: 'DNI', docNumber: '' });
    void loadReady();
    document.querySelector<HTMLInputElement>('[data-deliver-code]')?.focus();
  };

  return (
    <>
      <PageHeader
        title="Entregar"
        subtitle={branch ? `Mostrador · ${branch.name}` : 'Mostrador'}
        actions={
          desk && desk.branches.length > 1 ? (
            <Select label="Sucursal" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {desk.branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} · {b.locationName}
                </option>
              ))}
            </Select>
          ) : undefined
        }
      />
      <div className={`${PAGE_BODY} max-w-[90rem]`}>
        {deskError && <Alert>{deskError}</Alert>}
        {!desk && !deskError && <Loading what="el mostrador" />}
        {desk && desk.branches.length === 0 && (
          <Empty>No trabajas en ninguna sucursal donde se recojan encomiendas.</Empty>
        )}
        {desk && desk.branches.length > 0 && (
          <div className="flex flex-wrap items-start gap-5">
            <section aria-labelledby="deliver-search" className={`${CARD} min-w-0 flex-[1_1_28rem]`}>
              <h2 id="deliver-search" className={CARD_TITLE}>
                Buscar la encomienda
              </h2>
              {/* Se busca por código o por documento: ninguno es obligatorio por sí solo. */}
              <form className="flex flex-col gap-4" noValidate onSubmit={submit}>
                <Input
                  data-deliver-code
                  label="Código o etiqueta"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="YE-XXXXX-XXXXX"
                  maxLength={40}
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                />
                <DocFields value={doc} onChange={setDoc} />
                <div className="flex flex-wrap gap-3">
                  <button type="submit" className={PRIMARY}>
                    Buscar
                  </button>
                  <button type="button" className={SECONDARY} onClick={() => setScanning(true)}>
                    Escanear etiqueta
                  </button>
                  {found && (
                    <button type="button" className={SECONDARY} onClick={() => setFound(null)}>
                      Ver las listas
                    </button>
                  )}
                </div>
              </form>
              {error && <Alert>{error}</Alert>}
              {found ? (
                found.length === 0 ? (
                  <Empty>No se encontró ninguna encomienda con esa búsqueda.</Empty>
                ) : (
                  <Pickups caption="Encontradas" rows={found} current={selected} onOpen={setSelected} />
                )
              ) : !ready ? (
                <Loading what="las encomiendas listas" />
              ) : ready.length === 0 ? (
                <Empty>No hay encomiendas listas para recoger en {branch?.name}.</Empty>
              ) : (
                <Pickups
                  caption={`Listas para recoger en ${branch?.name ?? 'la sucursal'}`}
                  rows={ready}
                  current={selected}
                  onOpen={setSelected}
                />
              )}
            </section>
            {selected && (
              <DeliverCard
                key={selected}
                id={selected}
                desk={desk}
                onChanged={() => void loadReady()}
                onNext={next}
              />
            )}
          </div>
        )}
      </div>
      {scanning && (
        <ScanDialog
          onClose={() => setScanning(false)}
          onCode={(text) => {
            setScanning(false);
            setCode(text);
            const c = searchCode(text);
            if (c) void search({ code: c });
          }}
        />
      )}
    </>
  );
}

function Pickups({
  caption,
  rows,
  current,
  onOpen,
}: {
  caption: string;
  rows: ShipmentSummary[];
  current: string | null;
  onOpen: (id: string) => void;
}) {
  return (
    <ScrollRegion label={caption}>
      <table className="w-full min-w-[20rem] border-collapse text-left text-sm">
        <caption className="pb-2 text-left text-sm text-ink-muted">{caption}</caption>
        <thead>
          <tr className="bg-canvas">
            {['Encomienda', 'Destinatario'].map((h) => (
              <th key={h} scope="col" className="px-3 py-2.5">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => (
            <tr key={s.id} className={`border-t border-divider ${s.id === current ? 'bg-canvas' : ''}`}>
              <th scope="row" className="px-3 py-1 align-top font-normal">
                <button
                  type="button"
                  aria-current={s.id === current ? 'true' : undefined}
                  onClick={() => onOpen(s.id)}
                  className="min-h-11 text-[0.9375rem] font-bold whitespace-nowrap underline underline-offset-4"
                >
                  {s.label}
                </button>
                <span className="block pb-2">
                  {s.status !== 'READY_FOR_PICKUP' ? (
                    <Chip tone={SHIPMENT_STATUS[s.status].tone}>{SHIPMENT_STATUS[s.status].label}</Chip>
                  ) : s.paid ? (
                    <Chip tone="ok">Pagada</Chip>
                  ) : (
                    <Chip tone="warn">Cobrar S/ {s.total}</Chip>
                  )}
                </span>
              </th>
              <td className="px-3 py-3 align-top break-words">
                {s.recipientName}
                <span className="block text-ink-muted">
                  {bultos(s.packages)} · {s.origin.locationName}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

/** Una acción con su espera y su error, dentro del recuadro de la encomienda. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<string | null>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      setError(await fn());
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

function Fieldset({ legend, children }: { legend: string; children: ReactNode }) {
  return (
    <fieldset className="flex min-w-0 flex-col gap-4 rounded-xl border border-divider p-4">
      <legend className="px-2 font-bold">{legend}</legend>
      {children}
    </fieldset>
  );
}

function Who({ value, onChange, hint }: { value: Person; onChange: (p: Person) => void; hint: string }) {
  return (
    <Fieldset legend="Quién recoge">
      <DocFields value={value} types={PERSON_DOC_TYPES} onChange={(d) => onChange({ ...value, ...d })} />
      <NameFields
        givenNames={value.givenNames}
        lastNames={value.lastNames}
        onChange={(v) => onChange({ ...value, ...v })}
      />
      <p className="text-sm text-ink-muted">{hint}</p>
    </Fieldset>
  );
}

const busyLabel = (busy: boolean, label: string) => (busy ? 'Un momento…' : label);
/** Los bultos que esperan en la sucursal: los que se entregan. */
const waiting = (s: Shipment) => s.packages.filter((p) => p.status === 'STORED').length;

function DeliverCard({
  id,
  desk,
  onChanged,
  onNext,
}: {
  id: string;
  desk: DeliveryDesk;
  onChanged: () => void;
  onNext: () => void;
}) {
  const [s, setS] = useState<Shipment | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<'main' | 'exceptional' | 'key'>('main');
  const [notice, setNotice] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let active = true;
    shipmentsApi
      .get(id)
      .then((x) => active && setS(x))
      .catch((e: unknown) => active && setLoadError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [id]);
  const loaded = s !== null;
  useEffect(() => {
    if (loaded) heading.current?.focus();
  }, [loaded]);
  const update = (next: Shipment, message: string | null = null) => {
    setS(next);
    setNotice(message);
    onChanged();
  };
  const reload = async () => update(await shipmentsApi.get(id));

  if (!s) {
    return (
      <section aria-labelledby="deliver-card" className={`${CARD} min-w-0 flex-[999_1_32rem]`}>
        <h2 id="deliver-card" className={CARD_TITLE}>
          Encomienda
        </h2>
        {loadError ? <Alert>{loadError}</Alert> : <Loading what="la encomienda" />}
      </section>
    );
  }
  const weight = s.packages.reduce((sum, p) => sum + Number(p.weightKg), 0).toFixed(3);
  const status = SHIPMENT_STATUS[s.status];
  const here = desk.branches.some((b) => b.id === s.destination.id);
  const given = s.deliveries.filter((d) => d.method !== 'RETURN').at(-1);
  const key = s.keyStatus;
  return (
    <section aria-labelledby="deliver-card" className={`${CARD} min-w-0 flex-[999_1_32rem] gap-4`}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="deliver-card" ref={heading} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
          {s.label}
        </h2>
        <Chip tone={status.tone}>{status.label}</Chip>
      </div>
      <p className="text-sm text-ink-muted">
        De {fullName(s.sender)}, {s.origin.locationName} · {bultos(s.packages.length)} de {kg(weight)} kg ·{' '}
        {s.description}
      </p>
      {notice && <Success>{notice}</Success>}
      {s.status === 'DELIVERED' && given ? (
        <Delivered s={s} onChanged={update} onNext={onNext} />
      ) : s.status !== 'READY_FOR_PICKUP' || !here ? (
        <NotHere s={s} here={here} />
      ) : !s.paid ? (
        <Collect s={s} desk={desk} onPaid={(x) => update(x, `Cobrado: S/ ${x.total}.`)} />
      ) : (
        <>
          <Paid s={s} />
          {mode === 'key' ? (
            <KeyPanel
              s={s}
              fourEyes={desk.rules.pinResetFourEyes}
              onBack={() => setMode('main')}
              onDone={async (x, message) => {
                setMode('main');
                update(x, message);
              }}
            />
          ) : mode === 'exceptional' ? (
            <Exceptional s={s} rules={desk.rules} onShipment={update} onBack={() => setMode('main')} />
          ) : key?.status === 'LOCKED' ? (
            <Locked
              rules={desk.rules}
              onKey={() => setMode('key')}
              onExceptional={() => setMode('exceptional')}
            />
          ) : (
            <Deliver
              s={s}
              rules={desk.rules}
              onDelivered={(x) => update(x)}
              onWrongPin={reload}
              onExceptional={() => setMode('exceptional')}
            />
          )}
        </>
      )}
    </section>
  );
}

function NotHere({ s, here }: { s: Shipment; here: boolean }) {
  const closed = s.status === 'RETURNED' || s.status === 'CANCELLED' || s.status === 'DELIVERED';
  return (
    <>
      <p className="text-[0.9375rem]">
        {closed
          ? `Está ${SHIPMENT_STATUS[s.status].label.toLowerCase()}: ya no se entrega.`
          : !here
            ? `Se recoge en ${s.destination.name}, ${s.destination.locationName}: no trabajas ahí.`
            : `Todavía no está lista para recoger: ${SHIPMENT_STATUS[s.status].label.toLowerCase()}.`}
      </p>
      <div>
        <Link href={`/panel/encomiendas?encomienda=${s.id}`} className={SECONDARY}>
          Ver la ficha
        </Link>
      </div>
    </>
  );
}

function Paid({ s }: { s: Shipment }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
      <p>
        <strong>Pago</strong> · S/ {s.total}
        {s.sale && `, ${paysText(s.sale.payments)}`}
      </p>
      <Chip tone="ok">Pagada</Chip>
    </div>
  );
}

/** Pago en destino: se cobra en un mostrador de su sucursal antes de entregar. */
function Collect({ s, desk, onPaid }: { s: Shipment; desk: DeliveryDesk; onPaid: (s: Shipment) => void }) {
  const channels = desk.channels.filter((c) => c.branchId === s.destination.id || c.branchId === s.origin.id);
  const total = cents(s.total) ?? 0;
  const [channelId, setChannelId] = useState(channels[0]?.id ?? '');
  const [payments, setPayments] = useState<PaymentDraft[]>([newPayment(s.total)]);
  const key = useIdempotencyKey();
  const { busy, error, run } = useAction();
  const collect = () =>
    run(async () => {
      const paid = paidCents(payments);
      if (paid === null) return 'Escribe el monto de cada pago (p. ej., 50.00)';
      if (payments.some((p) => p.option !== 'CASH' && p.reference.trim() === ''))
        return 'Escribe el número de operación de cada pago que no es en efectivo';
      if (paid !== total) return `Los pagos suman ${soles(paid)} y el total es ${soles(total)}`;
      const parsed = CollectRequestSchema.safeParse({ channelId, payments: payments.map(paymentInput) });
      if (!parsed.success) return parsed.error.issues[0]?.message ?? 'Revisa el cobro';
      onPaid(await deliveriesApi.collect(key(parsed.data), s.id, parsed.data));
      return null;
    });
  if (channels.length === 0) {
    return (
      <Warning>
        Pago en destino: falta cobrar S/ {s.total}, y no atiendes un mostrador en {s.destination.name}. Que lo
        cobre quien sí atiende ahí.
      </Warning>
    );
  }
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void collect();
      }}
    >
      <Warning>Pago en destino: cobra S/ {s.total} antes de entregar.</Warning>
      {channels.length > 1 && (
        <Select label="Mostrador" value={channelId} onChange={(e) => setChannelId(e.target.value)}>
          {channels.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      )}
      <PaymentFields payments={payments} total={total} onChange={setPayments} />
      {error && <Alert>{error}</Alert>}
      <div>
        <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
          {busyLabel(busy, `Cobrar S/ ${s.total}`)}
        </button>
      </div>
    </form>
  );
}

function Deliver({
  s,
  rules,
  onDelivered,
  onWrongPin,
  onExceptional,
}: {
  s: Shipment;
  rules: Rules;
  onDelivered: (s: Shipment) => void;
  onWrongPin: () => Promise<void>;
  onExceptional: () => void;
}) {
  const key = s.keyStatus?.status === 'ACTIVE';
  const [person, setPerson] = useState<Person>(NO_PERSON);
  const [pin, setPin] = useState('');
  const [notes, setNotes] = useState('');
  const { busy, error, run } = useAction();
  const n = waiting(s);
  const deliver = () =>
    run(async () => {
      const parsed = DeliverRequestSchema.safeParse({ pin: key ? pin : null, receiver: person, notes });
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        if (issue?.path[0] === 'pin') return 'La clave son 4 dígitos: que la escriba quien recoge';
        return issue?.message && issue.code === 'custom'
          ? issue.message
          : 'Escribe el documento, los nombres y los apellidos de quien recoge';
      }
      try {
        onDelivered(await deliveriesApi.deliver(s.id, parsed.data));
        return null;
      } catch (e) {
        if (e instanceof AuthRequestError && e.code === 'DELIVERY_PIN_INVALID') {
          setPin('');
          const left = Number(/(\d+)\s*$/.exec(e.message)?.[1] ?? 0);
          await onWrongPin();
          return `La clave no es correcta. Quedan ${left} de ${rules.deliveryPinMaxAttempts} intentos; después, solo el remitente puede cambiarla.`;
        }
        if (e instanceof AuthRequestError && e.code === 'DELIVERY_PIN_LOCKED') {
          await onWrongPin();
          return null;
        }
        throw e;
      }
    });
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void deliver();
      }}
    >
      <Who
        value={person}
        onChange={setPerson}
        hint={
          key && !rules.requireRecipientIdOnDelivery
            ? 'Recoge quien tiene la clave. Pide su documento y escribe lo que dice.'
            : 'Pide el documento y escribe lo que dice. Debe ser el del destinatario o el de alguien que el remitente autorizó antes.'
        }
      />
      {key && (
        <Fieldset legend="Clave de entrega">
          <div className="max-w-60">
            <PinInput label="La escribe quien recoge" value={pin} onChange={setPin} />
          </div>
        </Fieldset>
      )}
      <Input
        label="Notas (opcional)"
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        maxLength={300}
        autoComplete="off"
      />
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap gap-3">
        <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
          {busyLabel(busy, `Entregar ${bultos(n)}`)}
        </button>
        {key && rules.exceptionalDeliveryEnabled && (
          <button type="button" className={SECONDARY} disabled={busy} onClick={onExceptional}>
            No tiene la clave
          </button>
        )}
      </div>
    </form>
  );
}

function Locked({
  rules,
  onKey,
  onExceptional,
}: {
  rules: Rules;
  onKey: () => void;
  onExceptional: () => void;
}) {
  return (
    <>
      <Alert>
        Clave bloqueada: se agotaron los {rules.deliveryPinMaxAttempts} intentos. Ni la clave correcta
        entrega. El remitente puede elegir otra con su documento.
      </Alert>
      <div className="flex flex-wrap gap-3">
        <button type="button" className={PRIMARY} onClick={onKey}>
          Cambiar la clave con el remitente
        </button>
        {rules.exceptionalDeliveryEnabled && (
          <button type="button" className={SECONDARY} onClick={onExceptional}>
            Pedir entrega excepcional
          </button>
        )}
      </div>
    </>
  );
}

const TAKE = {
  DOCUMENT: 'Tomar foto del documento',
  SIGNATURE: 'Tomar foto de la firma',
  PHOTO: 'Tomar una foto',
} as const satisfies Record<EvidenceKind, string>;

const validApprovals = (a: ShipmentAuthorization) =>
  new Set(a.approvals.filter((p) => Date.parse(p.expiresAt) > Date.now()).map((p) => p.level)).size;

/**
 * Sin la clave (9.4b): solo al destinatario, con su documento, el motivo explicado, la evidencia que pide la empresa y la
 * aprobación de un supervisor en su propia sesión (dos, desde el valor declarado que fijó la empresa).
 */
function Exceptional({
  s,
  rules,
  onShipment,
  onBack,
}: {
  s: Shipment;
  rules: Rules;
  onShipment: (s: Shipment, message?: string | null) => void;
  onBack: () => void;
}) {
  const [reasonCode, setReasonCode] = useState<ExceptionalReason>('SENDER_UNREACHABLE');
  const [reason, setReason] = useState('');
  const [person, setPerson] = useState<Person>(() => ({
    ...NO_PERSON,
    ...(s.recipient.docType !== 'RUC' && {
      docType: s.recipient.docType,
      givenNames: s.recipient.givenNames,
      lastNames: s.recipient.lastNames ?? '',
    }),
  }));
  const [notes, setNotes] = useState('');
  const [asked, setAsked] = useState<ShipmentAuthorization | null>(null);
  const [checked, setChecked] = useState(false);
  /** Las fotos tomadas antes de pedir: se suben con el pedido. */
  const [photos, setPhotos] = useState<Partial<Record<EvidenceKind, Blob>>>({});
  const { busy, error, setError, run } = useAction();

  const find = useCallback(async () => {
    const { authorizations } = await shipmentsApi.authorizations();
    const mine = authorizations.find(
      (a) => a.shipmentId === s.id && a.kind === 'EXCEPTIONAL_DELIVERY' && a.mine && a.consumedAt === null,
    );
    setAsked(mine ?? null);
  }, [s.id]);
  // Un pedido anterior de esta persona se retoma (otra pestaña, o volvió a abrir la encomienda).
  useEffect(() => {
    find()
      .catch(() => undefined)
      .finally(() => setChecked(true));
  }, [find]);

  const required = rules.exceptionalDeliveryRequiredEvidence;
  const uploaded = new Set(
    s.evidence.filter((e) => e.target === 'AUTHORIZATION' && e.targetId === asked?.id).map((e) => e.kind),
  );
  const have = (k: EvidenceKind) => (asked ? uploaded.has(k) : photos[k] !== undefined);
  const missing = required.filter((k) => !have(k));
  const threshold = rules.exceptionalDeliverySecondApprovalThreshold;
  const two = threshold !== null && s.declaredValue !== null && Number(s.declaredValue) >= Number(threshold);
  const approvals = asked ? validApprovals(asked) : 0;
  const approved = asked !== null && approvals >= asked.requiredApprovals;

  const take = async (kind: EvidenceKind, file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      const blob = await shrinkPhoto(file);
      if (asked)
        await run(async () => (onShipment(await deliveriesApi.requestEvidence(asked.id, kind, blob)), null));
      else setPhotos((p) => ({ ...p, [kind]: blob }));
    } catch {
      setError('No se pudo leer esa foto: tómala otra vez.');
    }
  };
  const ask = () =>
    run(async () => {
      const parsed = ExceptionalRequestSchema.safeParse({ reasonCode, reason, receiver: person });
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return issue?.path[0] === 'reason'
          ? (issue.message ?? 'Explica el motivo')
          : issue?.code === 'custom'
            ? issue.message
            : 'Escribe el documento, los nombres y los apellidos de quien recoge';
      }
      if (missing.length > 0) return `Falta la foto: ${missing.map((k) => EVIDENCE_LABELS[k]).join(', ')}`;
      const a = await deliveriesApi.askExceptional(s.id, parsed.data);
      setAsked(a);
      let latest: Shipment | null = null;
      for (const [kind, blob] of Object.entries(photos) as [EvidenceKind, Blob][]) {
        latest = await deliveriesApi.requestEvidence(a.id, kind, blob);
        setPhotos((p) => ({ ...p, [kind]: undefined }));
      }
      if (latest) onShipment(latest);
      return null;
    });
  const deliver = () =>
    run(async () => {
      if (!asked) return null;
      const parsed = ExceptionalDeliverRequestSchema.safeParse({
        authorizationId: asked.id,
        receiver: person,
        notes,
      });
      if (!parsed.success) return 'Escribe el documento, los nombres y los apellidos de quien recoge';
      onShipment(await deliveriesApi.deliverExceptional(s.id, parsed.data));
      return null;
    });
  const check = () =>
    run(async () => {
      await find();
      return null;
    });

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void (approved ? deliver() : asked ? check() : ask());
      }}
    >
      <Warning>
        Entrega sin clave: solo al destinatario en persona, con su documento, y con la aprobación de{' '}
        {two ? 'dos supervisores' : 'un supervisor'} en su propia sesión.
      </Warning>
      {!checked ? (
        <Loading what="el pedido" />
      ) : asked ? (
        <div role="status" className="flex flex-col gap-2 text-sm">
          <p className="flex flex-wrap items-center gap-2">
            <strong>
              Pedido a las {when(asked.requestedAt)}: {EXCEPTIONAL_REASON[asked.reasonCode ?? 'OTHER']}
            </strong>
            <Chip tone={approved ? 'ok' : 'warn'}>
              {approvals} de {asked.requiredApprovals}{' '}
              {asked.requiredApprovals === 1 ? 'aprobación' : 'aprobaciones'}
            </Chip>
          </p>
          {approved ? (
            <Info>Aprobada. Vale 15 minutos y se usa una vez: entrega ahora.</Info>
          ) : (
            <p>
              Lo aprueba otra persona en Excepciones, en su propia sesión. Cuando lo haga, comprueba la
              aprobación.
            </p>
          )}
        </div>
      ) : (
        <>
          <Select
            label="Motivo"
            value={reasonCode}
            onChange={(e) => setReasonCode(e.target.value as ExceptionalReason)}
          >
            {EXCEPTIONAL_REASONS.map((r) => (
              <option key={r} value={r}>
                {EXCEPTIONAL_REASON[r]}
              </option>
            ))}
          </Select>
          <Textarea
            label="Explícalo (20 letras o más)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            required
            minLength={20}
            maxLength={300}
            rows={3}
          />
        </>
      )}
      <Who
        value={person}
        onChange={setPerson}
        hint={`Solo ${fullName(s.recipient)}, con su ${docName(s.recipient.docType)}: escribe lo que dice.`}
      />
      {required.length > 0 && (
        <div className="flex flex-col gap-2">
          <h3 className="font-bold">Evidencia que pide la empresa</h3>
          <p className="flex flex-wrap gap-2">
            {required.map((k) => (
              <Chip key={k} tone={have(k) ? 'ok' : 'warn'}>
                {EVIDENCE_LABELS[k][0]?.toUpperCase()}
                {EVIDENCE_LABELS[k].slice(1)}: {have(k) ? 'lista' : 'falta'}
              </Chip>
            ))}
          </p>
          <div className="flex flex-wrap gap-3">
            {required.map((k) => (
              <PhotoButton key={k} label={TAKE[k]} onFile={(f) => void take(k, f)} />
            ))}
          </div>
        </div>
      )}
      {approved && (
        <Input
          label="Notas (opcional)"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          maxLength={300}
          autoComplete="off"
        />
      )}
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap gap-3">
        {checked && (
          <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
            {busyLabel(
              busy,
              approved
                ? `Entregar ${bultos(waiting(s))}`
                : asked
                  ? 'Comprobar la aprobación'
                  : 'Pedir aprobación',
            )}
          </button>
        )}
        <button type="button" className={SECONDARY} disabled={busy} onClick={onBack}>
          Volver
        </button>
      </div>
      {two && (
        <p className="text-sm text-ink-muted">
          Valor declarado S/ {s.declaredValue}: la empresa pide dos aprobaciones desde S/ {threshold}.
        </p>
      )}
    </form>
  );
}

/** Una foto con la cámara trasera del celular (o un archivo, en la computadora). */
function PhotoButton({ label, onFile }: { label: string; onFile: (f: File | undefined) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button type="button" className={SECONDARY} onClick={() => input.current?.click()}>
        {label}
      </button>
      <input
        ref={input}
        type="file"
        accept="image/*"
        capture="environment"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          onFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
    </>
  );
}

function Delivered({
  s,
  onChanged,
  onNext,
}: {
  s: Shipment;
  onChanged: (s: Shipment, message?: string | null) => void;
  onNext: () => void;
}) {
  const d = s.deliveries.filter((x) => x.method !== 'RETURN').at(-1);
  const { busy, error, setError, run } = useAction();
  if (!d) return null;
  const photos = s.evidence.filter((e) => e.target === 'DELIVERY' && e.targetId === d.id).length;
  const how =
    d.method === 'PIN'
      ? 'Clave y documento'
      : d.method === 'EXCEPTIONAL'
        ? 'Sin clave, con aprobación'
        : 'Documento';
  return (
    <>
      <Success>
        Entregada a {fullName(d.receiver)}, {when(d.deliveredAt)}.
      </Success>
      <dl className="flex flex-col gap-2.5 text-sm">
        {(
          [
            ['Bultos', `${d.packages} de ${s.packages.length}`],
            ['Con', how],
            ['Entregó', [d.deliveredBy, d.branchName].filter(Boolean).join(' · ')],
            ...(photos > 0 ? [['Fotos', String(photos)]] : []),
          ] as [string, string][]
        ).map(([k, v]) => (
          <div key={k} className="flex flex-wrap justify-between gap-x-4">
            <dt className="text-ink-muted">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {error && <Alert>{error}</Alert>}
      <div className="flex flex-wrap gap-3">
        <PhotoButton
          label={busy ? 'Subiendo…' : 'Agregar foto de la entrega'}
          onFile={(f) => {
            if (!f) return;
            setError(null);
            void run(async () => {
              const blob = await shrinkPhoto(f).catch(() => null);
              if (!blob) return 'No se pudo leer esa foto: tómala otra vez.';
              onChanged(await deliveriesApi.deliveryEvidence(d.id, 'PHOTO', blob), 'Foto agregada.');
              return null;
            });
          }}
        />
        <button type="button" className={PRIMARY} onClick={onNext}>
          Entregar otra
        </button>
      </div>
    </>
  );
}
