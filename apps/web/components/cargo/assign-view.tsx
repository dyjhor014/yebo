'use client';

import type { CargoDeskTripOffer, CargoItem, CargoOrder } from '@yebo/contracts';
import { Alert, PRIMARY, SECONDARY, ScrollRegion, Select, Success, Warning } from '@yebo/ui/form';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { CARD, CARD_TITLE, Check, Chip, Empty, Loading, PAGE_BODY, PageHeader } from '@/components/panel/kit';
import { FIELDSET, LEGEND } from '@/components/parcels/parcel-fields';
import { AuthRequestError } from '@/lib/auth-client';
import {
  assignProblem,
  buildAssignment,
  dropBusy,
  fitOf,
  fitRows,
  newAssignment,
  offersFor,
  spaceText,
  toggleSlot,
  zoneBars,
  type AssignDraft,
  type FitRow,
  type LinePlace,
} from '@/lib/cargo-assign';
import { ASSIGNMENT_STATUS, isActive, lineName, placements, totalKilos } from '@/lib/cargo-format';
import { cargoApi } from '@/lib/panel-api';
import { when } from '@/lib/shipment-format';
import { errorMessage } from '@/lib/site-api';
import { OccupancyBars } from './occupancy-bars';
import { tripName, useBoard, useTrips } from './use-cargo-trips';
import { SlotPlan } from './zone-plan';

const orderHref = (id: string) => `/panel/pedidos?pedido=${id}`;

/** Asignar un pedido contratado a un viaje (Fase 10.5b, maqueta aprobada): viaje, zona, espacio y lo que queda. */
export function AssignView() {
  const id = useSearchParams().get('pedido');
  const [order, setOrder] = useState<CargoOrder | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!id) return;
    let active = true;
    cargoApi
      .get(id)
      .then((o) => active && setOrder(o))
      .catch((e: unknown) => active && setError(errorMessage(e)));
    return () => {
      active = false;
    };
  }, [id]);
  const pending = order ? placements(order).flatMap((p) => (p.assignment ? [] : [p.line])) : [];
  return (
    <>
      <PageHeader
        title="Asignar a un viaje"
        subtitle={
          order
            ? `${order.label} · ${order.origin.locationName} → ${order.destination.locationName} · ${totalKilos(order.lines)}`
            : 'El lugar de cada renglón de un pedido contratado'
        }
      />
      <div className={`${PAGE_BODY} max-w-[90rem]`}>
        {error && <Alert>{error}</Alert>}
        {!id && (
          <Empty>
            Elige primero el pedido en{' '}
            <Link href="/panel/pedidos" className="font-semibold underline underline-offset-4">
              Pedidos
            </Link>
            .
          </Empty>
        )}
        {id && !order && !error && <Loading what="el pedido" />}
        {order &&
          (order.status !== 'CONTRACTED' && order.status !== 'SCHEDULED' ? (
            <Closed order={order}>
              {order.contract
                ? 'Este pedido ya no se asigna: está en camino, entregado o anulado.'
                : 'Este pedido aún no está contratado: contrátalo antes de darle un viaje.'}
            </Closed>
          ) : pending.length === 0 ? (
            <Closed order={order}>Todos los renglones de este pedido ya tienen viaje.</Closed>
          ) : (
            <Assign order={order} pending={pending} onOrder={setOrder} />
          ))}
      </div>
    </>
  );
}

function Closed({ order, children }: { order: CargoOrder; children: string }) {
  return (
    <>
      <Empty>{children}</Empty>
      <Link href={orderHref(order.id)} className={`${SECONDARY} self-start`}>
        Ver el pedido
      </Link>
    </>
  );
}

const renglones = (n: number) => (n === 1 ? 'el renglón' : `los ${n} renglones`);

function Assign({
  order,
  pending,
  onOrder,
}: {
  order: CargoOrder;
  pending: CargoItem[];
  onOrder: (o: CargoOrder) => void;
}) {
  const { trips, tripsError } = useTrips(order.origin.id, order.destination.id);
  const [tripId, setTripId] = useState('');
  const trip = trips?.find((t) => t.id === tripId);
  const { board, boardError, reloadBoard } = useBoard(order.origin.id, order.destination.id, trip?.id ?? '');
  const [state, setState] = useState<{ tripId: string; draft: AssignDraft }>({ tripId: '', draft: {} });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [done, setDone] = useState<{ order: CargoOrder; seqs: number[]; trip: CargoDeskTripOffer } | null>(
    null,
  );
  const heading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);

  // Con otro viaje se propone de nuevo; al volver a leer el mismo, se conserva lo elegido.
  useEffect(() => {
    if (board && board.trip.id !== state.tripId)
      setState({ tripId: board.trip.id, draft: newAssignment(board, pending) });
  }, [board, state.tripId, pending]);
  useEffect(() => {
    if (done || tripId) heading.current?.focus();
  }, [done, tripId]);
  useEffect(() => {
    if (error || notice) alert.current?.scrollIntoView({ block: 'nearest' });
  }, [error, notice]);

  if (done) return <Done {...done} heading={heading} />;

  const draft = state.draft;
  const set = (seq: number, place: LinePlace) => {
    setError(null);
    setState((prev) => ({ ...prev, draft: { ...prev.draft, [seq]: place } }));
  };
  const going = pending.filter((l) => draft[l.seq]?.include);
  const kinds = pending.map((l) => l.kind);

  /** No se asignó nada: se vuelve a leer el viaje y se suelta lo que otra persona ocupó. */
  const refused = async (e: unknown) => {
    const text = errorMessage(e);
    const none = 'No se asignó ningún renglón.';
    if (!(e instanceof AuthRequestError) || e.status !== 409) return setError(text);
    const fresh = await reloadBoard();
    const after = fresh && dropBusy(fresh, draft);
    if (after && after.lost.length > 0) {
      setState((prev) => ({ ...prev, draft: after.draft }));
      const what =
        after.lost.length === 1
          ? `el espacio ${after.lost[0] ?? ''}`
          : `los espacios ${after.lost.join(' y ')}`;
      return setNotice(`Alguien ocupó ${what} mientras elegías. ${none} Elige otro lugar.`);
    }
    // Otra persona pudo asignar, anular o cargar el mismo pedido.
    const now = await cargoApi.get(order.id).catch(() => null);
    if (now && (now.status !== order.status || now.assignments.length !== order.assignments.length))
      onOrder(now);
    setError(`${text}${/[.!?]$/.test(text) ? '' : '.'} ${none}`);
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !board || !trip) return;
    setNotice(null);
    const problem = assignProblem(board, pending, draft);
    if (problem) return setError(problem);
    const built = buildAssignment(trip.id, pending, draft);
    if (!built.ok) return setError(built.message);
    setBusy(true);
    setError(null);
    try {
      const next = await cargoApi.assign(order.id, built.data);
      setDone({ order: next, seqs: built.data.items.map((i) => i.itemSeq), trip });
    } catch (err) {
      await refused(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-start gap-5">
      <section aria-labelledby="assign-trip" className={`${CARD} min-w-0 flex-[1_1_18rem]`}>
        <h2 id="assign-trip" className={CARD_TITLE}>
          Viaje
        </h2>
        <p className="text-sm text-ink-muted">
          Viajes a la venta que paran en {order.origin.locationName} y después en{' '}
          {order.destination.locationName}.
        </p>
        {tripsError && <Alert>{tripsError}</Alert>}
        {trips === null && !tripsError && <Loading what="los viajes" />}
        {trips?.length === 0 && <Empty>No hay ninguno: ábrelo a la venta en Viajes.</Empty>}
        {trips && trips.length > 0 && (
          <ul aria-label="Viajes" className="flex flex-col">
            {trips.map((t) => (
              <TripRow
                key={t.id}
                trip={t}
                space={spaceText(t, kinds)}
                on={t.id === tripId}
                disabled={busy}
                onPick={() => {
                  setError(null);
                  setNotice(null);
                  setTripId(t.id);
                }}
              />
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="assign-places" className={`${CARD} min-w-0 flex-[3_1_30rem]`}>
        <h2 id="assign-places" ref={heading} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
          Dónde va cada renglón
        </h2>
        <div ref={alert} className="empty:hidden">
          {notice && (
            <div role="alert">
              <Warning>{notice}</Warning>
            </div>
          )}
          {error && <Alert>{error}</Alert>}
        </div>
        {boardError && <Alert>{boardError}</Alert>}
        {!trip ? (
          <Empty>Elige el viaje para ver dónde cabe {renglones(pending.length)}.</Empty>
        ) : !board || state.tripId !== trip.id ? (
          !boardError && <Loading what="los espacios" />
        ) : (
          <form className="flex flex-col gap-5" onSubmit={(e) => void submit(e)}>
            {pending.map((line) => (
              <LineFields
                key={line.seq}
                line={line}
                board={board}
                pending={pending}
                draft={draft}
                onChange={(place) => set(line.seq, place)}
              />
            ))}
            <p className="text-sm text-ink-muted">
              En las barras, lo gris ya está ocupado y lo turquesa es este pedido. Se muestra el tramo más
              lleno.
            </p>
            <div className="flex flex-wrap gap-3">
              <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
                {busy ? 'Asignando…' : `Asignar ${renglones(Math.max(1, going.length))}`}
              </button>
              <Link href={orderHref(order.id)} className={SECONDARY}>
                Volver al pedido
              </Link>
            </div>
            {going.length > 1 && (
              <p className="text-sm text-ink-muted">Se asignan todos o no se asigna ninguno.</p>
            )}
          </form>
        )}
      </section>
    </div>
  );
}

function TripRow({
  trip,
  space,
  on,
  disabled,
  onPick,
}: {
  trip: CargoDeskTripOffer;
  space: string[];
  on: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  return (
    <li className="flex flex-col items-start gap-2 border-t border-divider py-3 text-sm">
      <strong className="text-[0.9375rem]">{tripName(trip)}</strong>
      <span className="flex flex-col text-ink-muted">
        {trip.arrivalAt && <span>Llega el {when(trip.arrivalAt)}</span>}
        {space.length === 0 ? (
          <span>No lleva este tipo de carga.</span>
        ) : (
          space.map((s) => <span key={s}>{s}</span>)
        )}
      </span>
      {on ? (
        <Chip tone="dark">Elegido</Chip>
      ) : (
        space.length > 0 && (
          <button type="button" className={SECONDARY} disabled={disabled} onClick={onPick}>
            Elegir<span className="sr-only"> el viaje {tripName(trip)}</span>
          </button>
        )
      )}
    </li>
  );
}

function LineFields({
  line,
  board,
  pending,
  draft,
  onChange,
}: {
  line: CargoItem;
  board: NonNullable<ReturnType<typeof useBoard>['board']>;
  pending: CargoItem[];
  draft: AssignDraft;
  onChange: (place: LinePlace) => void;
}) {
  const place = draft[line.seq] ?? { include: false, zoneCode: '', slotCodes: [] };
  const zones = offersFor(board, pending, draft, line);
  const offer = zones.find((z) => z.zone.code === place.zoneCode);
  const other = offer?.reason ? zones.find((z) => z !== offer && z.reason === null) : undefined;
  const name = `${line.seq} · ${lineName(line)}`;
  return (
    <fieldset className={FIELDSET}>
      <legend className={LEGEND}>{name}</legend>
      {zones.length === 0 ? (
        <Empty>Este viaje no tiene una zona para este renglón: va en otro viaje.</Empty>
      ) : (
        <>
          {pending.length > 1 && (
            <Check
              label="Va en este viaje"
              checked={place.include}
              onChange={(include) => onChange({ ...place, include, slotCodes: [] })}
            />
          )}
          {place.include && (
            <>
              <Select
                label="Zona"
                value={place.zoneCode}
                onChange={(e) => onChange({ ...place, zoneCode: e.target.value, slotCodes: [] })}
                required
              >
                {zones.map((z) => (
                  <option key={z.zone.code} value={z.zone.code}>
                    {z.zone.name}
                  </option>
                ))}
              </Select>
              {offer && (
                <>
                  {offer.reason ? (
                    <div role="status" className="flex flex-col items-start gap-2.5">
                      <Warning>
                        {offer.reason}
                        {/[.!?]$/.test(offer.reason) ? '' : '.'}
                      </Warning>
                      {other && (
                        <button
                          type="button"
                          className={SECONDARY}
                          onClick={() => onChange({ ...place, zoneCode: other.zone.code, slotCodes: [] })}
                        >
                          Elegir {other.zone.name}
                        </button>
                      )}
                    </div>
                  ) : (
                    offer.zone.constraints?.manualApproval && (
                      <Warning>
                        Esta zona pide la aprobación de otra persona. Mientras tanto, el lugar queda ocupado.
                      </Warning>
                    )
                  )}
                  {offer.slots.length > 0 && (
                    <>
                      {line.quantity > 1 && (
                        <p className="text-sm text-ink-muted">
                          Elige {line.quantity} espacios, uno por unidad. Van {place.slotCodes.length}.
                        </p>
                      )}
                      <SlotPlan
                        offer={offer}
                        modality={board.modality}
                        picked={place.slotCodes}
                        onPick={(code) => onChange(toggleSlot(place, code, line.quantity))}
                      />
                    </>
                  )}
                  <FitTable name={name} rows={fitRows(fitOf(line), offer, place.slotCodes)} />
                  <OccupancyBars
                    label={`Ocupación de ${offer.zone.name}`}
                    bars={zoneBars(
                      board.zones.find((z) => z.code === offer.zone.code) ?? offer.zone,
                      pending,
                      draft,
                    )}
                  />
                </>
              )}
            </>
          )}
        </>
      )}
    </fieldset>
  );
}

function FitTable({ name, rows }: { name: string; rows: FitRow[] }) {
  return (
    <ScrollRegion label={`Medidas de ${name}`}>
      <table className="w-full border-collapse text-left text-sm">
        <caption className="pb-2 text-left text-sm text-ink-muted">Compatibilidad, por unidad</caption>
        <thead>
          <tr className="bg-canvas">
            {['Medida', 'Carga', 'Máximo', '¿Cabe?'].map((h) => (
              <th key={h} scope="col" className="px-0.5 py-2 sm:px-3">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.measure} className="border-t border-divider">
              <th scope="row" className="px-0.5 py-2 sm:px-3">
                {r.measure}
              </th>
              <td className="px-0.5 py-2 sm:px-3">{r.declared ?? 'Sin declarar'}</td>
              <td className="px-0.5 py-2 sm:px-3">{r.max ?? 'Sin máximo'}</td>
              <td className="px-0.5 py-2 sm:px-3">
                {r.fits === null ? (
                  <Chip tone="warn">Falta la medida</Chip>
                ) : r.fits ? (
                  <Chip tone="ok">Cabe</Chip>
                ) : (
                  <Chip tone="bad">No cabe</Chip>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

function Done({
  order,
  seqs,
  trip,
  heading,
}: {
  order: CargoOrder;
  seqs: number[];
  trip: CargoDeskTripOffer;
  heading: RefObject<HTMLHeadingElement | null>;
}) {
  const rows = placements(order).filter((p) => seqs.includes(p.line.seq));
  const waiting = order.assignments.some(
    (a) => isActive(a) && a.status === 'PLANNED' && seqs.includes(a.itemSeq),
  );
  const left = placements(order).filter((p) => p.assignment === null);
  return (
    <section aria-labelledby="assign-done" className={`${CARD} max-w-[52rem]`}>
      <h2 id="assign-done" ref={heading} tabIndex={-1} className={`${CARD_TITLE} outline-none`}>
        Viaje asignado
      </h2>
      <Success>
        {rows.length === 1 ? 'El renglón va' : `Los ${rows.length} renglones van`} en el viaje{' '}
        {tripName(trip)}.
      </Success>
      <ul aria-label="Viaje de cada renglón" className="flex flex-col">
        {rows.map(({ line, assignment: a }) => (
          <li
            key={line.id}
            className="flex items-center justify-between gap-4 border-t border-divider py-2.5 text-sm"
          >
            <span className="flex min-w-0 flex-col">
              <strong className="text-[0.9375rem]">
                {line.seq} · {lineName(line)}
              </strong>
              <span className="break-words text-ink-muted">
                {a && [a.fit.zone.name, ...a.slotCodes].join(', ')}
                {a?.status === 'PLANNED' && ' · lo aprueba otra persona'}
              </span>
            </span>
            {a && <Chip tone={ASSIGNMENT_STATUS[a.status].tone}>{ASSIGNMENT_STATUS[a.status].label}</Chip>}
          </li>
        ))}
      </ul>
      {waiting && (
        <p className="text-sm">
          Si nadie lo aprueba antes de que el viaje salga de {order.origin.locationName}, pierde su lugar.
        </p>
      )}
      {left.length > 0 && (
        <p className="text-sm">
          Falta darle viaje a: {left.map((p) => `${p.line.seq} · ${lineName(p.line)}`).join(', ')}.
        </p>
      )}
      <Link href={orderHref(order.id)} className={`${PRIMARY} self-start`}>
        Ver el pedido
      </Link>
    </section>
  );
}
