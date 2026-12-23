'use client';

import type {
  GoodsCategory,
  Place,
  RateService,
  RateTable,
  RateVersion,
  RateVersionPhase,
} from '@yebo/contracts';
import { Dialog } from '@yebo/ui/dialog';
import { Alert, Input, PRIMARY, SECONDARY, Select, Warning } from '@yebo/ui/form';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CARD,
  CARD_TITLE,
  Chip,
  DANGER_BUTTON,
  DialogActions,
  Empty,
  LiveStatus,
  Loading,
  PageHeader,
  ROW_ACTION,
  fmtDate,
  today,
  useLoad,
  useSubmit,
  type ChipTone,
} from '@/components/panel/kit';
import { usePanel } from '@/components/panel/panel-session';
import { ratesApi } from '@/lib/panel-api';
import { BASIS_NAME, SERVICE_NAME, buildDraft, formOf, newForm, type RateForm } from '@/lib/rate-draft';
import { errorMessage } from '@/lib/site-api';
import { GoodsCategories } from './goods-categories';
import { QuoteTester } from './quote-tester';
import { RateDraftForm, RulesTable, settingsSummary } from './rate-draft-form';

const PHASE: Record<RateVersionPhase, { label: string; tone: ChipTone }> = {
  DRAFT: { label: 'Borrador', tone: 'warn' },
  SCHEDULED: { label: 'Programada', tone: 'none' },
  CURRENT: { label: 'Vigente', tone: 'ok' },
  PAST: { label: 'Anterior', tone: 'none' },
  CANCELLED: { label: 'Anulada', tone: 'bad' },
};

type Data = { tables: RateTable[]; categories: GoodsCategory[]; places: Place[] };
async function load(): Promise<Data> {
  const [t, c, p] = await Promise.all([ratesApi.list(), ratesApi.categories(), ratesApi.places()]);
  return { tables: t.tables, categories: c.categories, places: p.locations };
}

/**
 * Tarifario (Fase 9.6a, maqueta aprobada; API de la 9.1): tarifarios con sus versiones. Lo publicado no cambia: un precio
 * nuevo se escribe en el borrador y se publica como otra versión. Fase 10.5e: también los de carga, con el metro lineal;
 * cada empresa ve los de sus módulos (encomiendas, carga o los dos).
 */
export function RatesView() {
  const { hasModule } = usePanel();
  const services = (['PARCEL', 'CARGO'] as const).filter((s) =>
    hasModule(s === 'PARCEL' ? 'PARCELS' : 'CARGO'),
  );
  const both = services.length > 1;
  const { data, error, reload } = useLoad(load);
  const [tab, setTab] = useState<'prices' | 'categories'>('prices');
  const [selected, setSelected] = useState('');
  const [naming, setNaming] = useState<{ item: RateTable | null } | null>(null);
  const [dirty, setDirty] = useState(false);
  /** Con cambios sin guardar, salir del borrador pide confirmación: lo que se haría después. */
  const [leaving, setLeaving] = useState<{ go: () => void } | null>(null);
  const [status, setStatus] = useState('');

  const table =
    data?.tables.find((t) => t.id === selected) ?? data?.tables.find((t) => !t.archived) ?? data?.tables[0];
  const guarded = (go: () => void) => (dirty ? setLeaving({ go }) : go());

  // Cerrar o recargar la página con cambios sin guardar también avisa.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const after = async (message: string) => {
    await reload();
    setStatus(message);
  };

  return (
    <>
      <PageHeader
        title="Tarifario"
        subtitle={`Precios de ${both ? 'las encomiendas y la carga' : services[0] === 'CARGO' ? 'la carga' : 'las encomiendas'} por trayecto, categoría y rango. Lo publicado no cambia: un precio nuevo es otra versión.`}
        actions={
          <button
            type="button"
            className={PRIMARY}
            disabled={!data}
            onClick={() => guarded(() => setNaming({ item: null }))}
          >
            Nuevo tarifario
          </button>
        }
      />
      <div className="flex w-full max-w-[84rem] flex-col gap-4 px-4 py-6 sm:px-8 lg:px-10">
        <LiveStatus message={status} />
        {error && <Alert>{error}</Alert>}
        {!data && !error && <Loading what="el tarifario" />}
        {data && (
          <>
            <nav aria-label="Vistas del tarifario" className="flex flex-wrap gap-2">
              {(
                [
                  ['prices', 'Precios'],
                  ['categories', 'Categorías'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-current={tab === id ? 'page' : undefined}
                  onClick={() => tab !== id && guarded(() => setTab(id))}
                  className={`min-h-11 rounded-[var(--radius-control)] border px-4 text-sm font-semibold ${
                    tab === id
                      ? 'border-ink bg-ink text-canvas'
                      : 'border-control bg-raised text-ink hover:bg-ink/5'
                  }`}
                >
                  {label}
                </button>
              ))}
            </nav>
            {tab === 'categories' && <GoodsCategories categories={data.categories} onChanged={after} />}
            {tab === 'prices' &&
              (data.tables.length === 0 || !table ? (
                <Empty>
                  Aún no hay tarifarios. Crea el primero y escribe sus precios: hasta publicar una versión no
                  se puede{' '}
                  {both ? 'recibir ni cotizar' : services[0] === 'CARGO' ? 'cotizar carga' : 'recibir'}.
                </Empty>
              ) : (
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
                  <TableList
                    tables={data.tables}
                    showService={both}
                    current={table}
                    onPick={(id) => id !== table.id && guarded(() => setSelected(id))}
                  />
                  <TableDetail
                    key={table.id}
                    table={table}
                    data={data}
                    dirty={dirty}
                    onDirty={setDirty}
                    guarded={guarded}
                    onRename={() => guarded(() => setNaming({ item: table }))}
                    onChanged={after}
                  />
                </div>
              ))}
          </>
        )}
      </div>
      {naming && (
        <NameDialog
          item={naming.item}
          services={services}
          onClose={() => setNaming(null)}
          onSaved={async (t) => {
            setNaming(null);
            setSelected(t.id);
            await after(`Tarifario ${t.name} guardado`);
          }}
        />
      )}
      {leaving && (
        <Dialog
          title="¿Salir sin guardar?"
          description="Los cambios del borrador que no guardaste se pierden."
          onRequestClose={() => setLeaving(null)}
        >
          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" className={SECONDARY} onClick={() => setLeaving(null)}>
              Seguir editando
            </button>
            <button
              type="button"
              className={DANGER_BUTTON}
              onClick={() => {
                setDirty(false);
                setLeaving(null);
                leaving.go();
              }}
            >
              Salir sin guardar
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

function TableList({
  tables,
  showService,
  current,
  onPick,
}: {
  tables: RateTable[];
  /** Con los dos módulos, cada tarifario dice para qué es. */
  showService: boolean;
  current: RateTable;
  onPick: (id: string) => void;
}) {
  return (
    <section aria-labelledby="rt-list" className={`${CARD} lg:w-72 lg:shrink-0`}>
      <h2 id="rt-list" className={CARD_TITLE}>
        Tarifarios
      </h2>
      <ul className="flex flex-col">
        {tables.map((t) => {
          const live = t.versions.find((v) => v.phase === 'CURRENT');
          const draft = t.versions.find((v) => v.phase === 'DRAFT');
          return (
            <li
              key={t.id}
              className="flex flex-col items-start gap-1 border-t border-divider py-2 first:border-t-0"
            >
              <button
                type="button"
                aria-current={t.id === current.id ? 'true' : undefined}
                className={`min-h-11 text-left text-[0.9375rem] underline underline-offset-4 ${
                  t.id === current.id ? 'font-bold' : 'font-medium'
                }`}
                onClick={() => onPick(t.id)}
              >
                {t.name}
              </button>
              <span className="flex flex-wrap gap-1.5">
                {showService && <Chip tone="none">{SERVICE_NAME[t.service]}</Chip>}
                {t.archived && <Chip tone="none">Archivado</Chip>}
                {live ? (
                  <Chip tone="ok">Vigente: v{live.version}</Chip>
                ) : (
                  !t.archived && <Chip tone="bad">Sin precios vigentes</Chip>
                )}
                {draft && <Chip tone="warn">Borrador v{draft.version}</Chip>}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function TableDetail({
  table,
  data,
  dirty,
  onDirty,
  guarded,
  onRename,
  onChanged,
}: {
  table: RateTable;
  data: Data;
  dirty: boolean;
  onDirty: (dirty: boolean) => void;
  guarded: (go: () => void) => void;
  onRename: () => void;
  onChanged: (message: string) => Promise<void>;
}) {
  const draftSummary = table.versions.find((v) => v.phase === 'DRAFT');
  const live = table.versions.find((v) => v.phase === 'CURRENT');
  const [shown, setShown] = useState<number | null>(
    draftSummary?.version ?? live?.version ?? table.versions[0]?.version ?? null,
  );
  const [version, setVersion] = useState<RateVersion | null>(null);
  const [form, setForm] = useState<RateForm | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [badRule, setBadRule] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [cancelling, setCancelling] = useState<number | null>(null);
  const alertBox = useRef<HTMLDivElement>(null);

  const open = useCallback(
    async (n: number) => {
      setError(null);
      setBadRule(null);
      try {
        const v = await ratesApi.version(table.id, n);
        setShown(n);
        setVersion(v);
        setForm(v.phase === 'DRAFT' ? formOf(v) : null);
        onDirty(false);
      } catch (e) {
        setError(errorMessage(e));
      }
    },
    [table.id, onDirty],
  );
  // Al entrar: el borrador si lo hay; si no, la vigente.
  const first = useRef(shown);
  useEffect(() => {
    if (first.current !== null) void open(first.current);
  }, [open]);

  const fail = (message: string) => {
    setError(message);
    // El aviso está arriba del formulario: se lleva la vista y el foco.
    requestAnimationFrame(() => alertBox.current?.focus());
  };
  const change = (f: RateForm) => {
    setForm(f);
    setBadRule(null);
    onDirty(true);
  };
  const startDraft = (from: RateVersion | null) => {
    setError(null);
    setVersion(null);
    setForm(from ? formOf(from) : newForm());
    onDirty(true);
  };

  const save = async () => {
    if (!form) return;
    const built = buildDraft(form);
    if (!built.ok) {
      setBadRule(built.rule);
      fail(built.rule === null ? built.message : `Regla ${built.rule + 1}: ${built.message}`);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const v = await ratesApi.saveDraft(table.id, {
        revision: version?.phase === 'DRAFT' ? version.revision : null,
        draft: built.draft,
      });
      setVersion(v);
      setShown(v.version);
      setForm(formOf(v));
      onDirty(false);
      await onChanged(`Borrador v${v.version} guardado`);
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleArchive = async () => {
    setError(null);
    try {
      await (table.archived ? ratesApi.restore(table.id) : ratesApi.archive(table.id));
      await onChanged(`${table.name} ${table.archived ? 'restaurado' : 'archivado'}`);
    } catch (e) {
      fail(errorMessage(e));
    }
  };

  const places = new Map(data.places.map((p) => [p.id, p.name]));
  const categories = new Map(data.categories.map((c) => [c.id, c.name]));
  const isDraft = version?.phase === 'DRAFT';
  const editing = form !== null && !table.archived;

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-4">
      {error && (
        <div ref={alertBox} tabIndex={-1}>
          <Alert>{error}</Alert>
        </div>
      )}
      <section aria-labelledby="rt-title" className={CARD}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="rt-title" className={CARD_TITLE}>
            {table.name}
          </h2>
          <div className="flex flex-wrap">
            {!table.archived && (
              <button type="button" className={ROW_ACTION} onClick={onRename}>
                Renombrar
              </button>
            )}
            <button type="button" className={ROW_ACTION} onClick={() => guarded(() => void toggleArchive())}>
              {table.archived ? 'Restaurar' : 'Archivar'}
            </button>
          </div>
        </div>
        {table.archived && (
          <Warning>
            Archivado: no se {table.service === 'CARGO' ? 'cotiza' : 'recibe'} con él. Restáuralo para
            cambiarlo.
          </Warning>
        )}
        {table.versions.length > 0 && (
          <ul aria-label="Versiones" className="flex flex-wrap gap-2">
            {table.versions.map((v) => (
              <li key={v.id}>
                <button
                  type="button"
                  aria-current={shown === v.version && (version !== null || !editing) ? 'true' : undefined}
                  onClick={() => guarded(() => void open(v.version))}
                  className="flex min-h-11 flex-wrap items-center gap-2 rounded-[var(--radius-control)] border border-control bg-raised px-3 text-sm font-semibold hover:bg-ink/5 aria-[current=true]:border-2 aria-[current=true]:border-ink"
                >
                  v{v.version}
                  <Chip tone={PHASE[v.phase].tone}>
                    {v.phase === 'SCHEDULED' && v.validFrom
                      ? `Desde el ${fmtDate(v.validFrom)}`
                      : PHASE[v.phase].label}
                  </Chip>
                </button>
              </li>
            ))}
          </ul>
        )}
        {!editing && !table.archived && !draftSummary && (
          <div className="flex flex-wrap gap-3">
            <button type="button" className={SECONDARY} onClick={() => startDraft(version ?? null)}>
              {version ? `Cambiar precios a partir de la v${version.version}` : 'Escribir los precios'}
            </button>
          </div>
        )}
      </section>

      {editing && form && (
        <section aria-labelledby="rt-draft" className={CARD}>
          <h2 id="rt-draft" className={CARD_TITLE}>
            {isDraft ? `Borrador v${version.version}` : 'Borrador nuevo'}
          </h2>
          <RateDraftForm
            service={table.service}
            form={form}
            onChange={change}
            places={data.places}
            categories={data.categories}
            badRule={badRule}
          />
          <div className="flex flex-wrap items-center gap-3 border-t border-divider pt-4">
            <button
              type="button"
              className={dirty || !isDraft ? PRIMARY : SECONDARY}
              disabled={busy}
              aria-busy={busy || undefined}
              onClick={() => void save()}
            >
              {busy ? 'Guardando…' : 'Guardar borrador'}
            </button>
            <button
              type="button"
              className={dirty || !isDraft ? SECONDARY : PRIMARY}
              disabled={busy || dirty || !isDraft}
              onClick={() => setPublishing(true)}
            >
              Publicar…
            </button>
            {isDraft && (
              <button
                type="button"
                className={DANGER_BUTTON}
                disabled={busy}
                onClick={() => setCancelling(version.version)}
              >
                Descartar borrador
              </button>
            )}
            <span className="text-sm text-ink-muted">
              {dirty ? 'Cambios sin guardar. Guarda para publicar.' : 'Guardado.'}
            </span>
          </div>
        </section>
      )}

      {(!form || table.archived) && version && (
        <section aria-labelledby="rt-view" className={CARD}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="rt-view" className={CARD_TITLE}>
              Versión {version.version}
            </h2>
            <Chip tone={PHASE[version.phase].tone}>{PHASE[version.phase].label}</Chip>
          </div>
          <p className="text-sm text-ink-muted">
            {BASIS_NAME[version.chargeBasis]}
            {version.validFrom && ` · desde el ${fmtDate(version.validFrom)}`} ·{' '}
            {settingsSummary(version, table.service)}
          </p>
          <RulesTable
            form={formOf(version)}
            places={places}
            categories={categories}
            label={`Reglas de la versión ${version.version}`}
          />
          {version.phase === 'SCHEDULED' && (
            <button
              type="button"
              className={`${DANGER_BUTTON} self-start`}
              onClick={() => setCancelling(version.version)}
            >
              Anular la versión {version.version}
            </button>
          )}
        </section>
      )}

      {!table.archived && (live || isDraft) && (
        <QuoteTester
          tableId={table.id}
          service={table.service}
          draft={isDraft && !dirty}
          hasLive={live !== undefined}
          places={data.places}
          categories={data.categories}
        />
      )}

      {publishing && version && (
        <PublishDialog
          tableId={table.id}
          service={table.service}
          version={version}
          onClose={() => setPublishing(false)}
          onPublished={async (v) => {
            setPublishing(false);
            setVersion(v);
            setForm(null);
            onDirty(false);
            await onChanged(`Versión ${v.version} publicada desde el ${fmtDate(v.validFrom ?? today())}`);
          }}
        />
      )}
      {cancelling !== null && (
        <CancelDialog
          tableId={table.id}
          number={cancelling}
          draft={isDraft}
          onClose={() => setCancelling(null)}
          onDone={async (v) => {
            setCancelling(null);
            setVersion(v);
            setForm(null);
            onDirty(false);
            await onChanged(isDraft ? 'Borrador descartado' : `Versión ${v.version} anulada`);
          }}
        />
      )}
    </div>
  );
}

function PublishDialog({
  tableId,
  service,
  version,
  onClose,
  onPublished,
}: {
  tableId: string;
  service: RateService;
  version: RateVersion;
  onClose: () => void;
  onPublished: (v: RateVersion) => Promise<void>;
}) {
  const [from, setFrom] = useState(() => today());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onPublished(await ratesApi.publish(tableId, { revision: version.revision, validFrom: from }));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={`Publicar la versión ${version.version}`}
      description={`Una versión publicada no cambia. ${
        service === 'CARGO'
          ? 'Vale para las cotizaciones nuevas: las ya emitidas conservan su precio.'
          : 'Vale para las encomiendas nuevas: las ya recibidas conservan su precio.'
      }`}
      onRequestClose={onClose}
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
        {error && <Alert>{error}</Alert>}
        <Input
          label="Vale desde"
          type="date"
          value={from}
          min={today()}
          onChange={(e) => setFrom(e.target.value)}
          required
          hint="Hoy o más adelante: nada se publica hacia atrás."
        />
        <div className="flex flex-wrap justify-end gap-3">
          <button type="button" className={SECONDARY} onClick={onClose}>
            Volver
          </button>
          <button type="submit" className={PRIMARY} disabled={busy} aria-busy={busy || undefined}>
            {busy ? 'Publicando…' : 'Publicar'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function CancelDialog({
  tableId,
  number,
  draft,
  onClose,
  onDone,
}: {
  tableId: string;
  number: number;
  draft: boolean;
  onClose: () => void;
  onDone: (v: RateVersion) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await onDone(await ratesApi.cancel(tableId, number));
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={draft ? `¿Descartar el borrador v${number}?` : `¿Anular la versión ${number}?`}
      description={
        draft
          ? 'Se pierden sus precios. Los vigentes no cambian.'
          : 'Todavía no empezó: no llegará a valer. No se puede deshacer.'
      }
      onRequestClose={onClose}
    >
      <div className="flex flex-col gap-4">
        {error && <Alert>{error}</Alert>}
        <div className="flex flex-wrap justify-end gap-3">
          <button type="button" className={SECONDARY} onClick={onClose}>
            Volver
          </button>
          <button
            type="button"
            className={DANGER_BUTTON}
            disabled={busy}
            aria-busy={busy || undefined}
            onClick={() => void run()}
          >
            {draft ? 'Descartar borrador' : 'Anular versión'}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

function NameDialog({
  item,
  services,
  onClose,
  onSaved,
}: {
  item: RateTable | null;
  services: readonly RateService[];
  onClose: () => void;
  onSaved: (t: RateTable) => Promise<void>;
}) {
  const [name, setName] = useState(item?.name ?? '');
  const [service, setService] = useState<RateService>(services[0] ?? 'PARCEL');
  const result = useRef<RateTable | null>(null);
  const { busy, error, submit } = useSubmit(async () => {
    if (result.current) await onSaved(result.current);
  });
  const save = submit(async () => {
    result.current = item ? await ratesApi.rename(item.id, name) : await ratesApi.create(name, service);
    return result.current;
  });
  return (
    <Dialog
      title={item ? `Renombrar ${item.name}` : 'Nuevo tarifario'}
      description={item ? undefined : 'Por ejemplo, «Fluvial regular» o «Expreso». Quien atiende elige uno.'}
      onRequestClose={onClose}
    >
      <form className="flex flex-col gap-4" onSubmit={(e) => void save(e)}>
        {error && <Alert>{error}</Alert>}
        <Input
          label="Nombre"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          minLength={2}
          maxLength={80}
        />
        {!item && services.length > 1 && (
          <Select
            label="Para"
            value={service}
            onChange={(e) => setService(e.target.value as RateService)}
            hint="No cambia después."
          >
            {services.map((s) => (
              <option key={s} value={s}>
                {SERVICE_NAME[s]}
              </option>
            ))}
          </Select>
        )}
        <DialogActions busy={busy} label={item ? 'Guardar nombre' : 'Crear tarifario'} onCancel={onClose} />
      </form>
    </Dialog>
  );
}
