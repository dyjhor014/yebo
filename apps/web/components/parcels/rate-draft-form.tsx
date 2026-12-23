'use client';

import {
  AMOUNT_STEPS,
  BASES_WITH_VOLUME,
  LINEAR_STEPS,
  VOLUME_STEPS,
  WEIGHT_STEPS,
  type ChargeBasis,
  type GoodsCategory,
  type Place,
  type RateService,
  type RateVersion,
} from '@yebo/contracts';
import { Dialog } from '@yebo/ui/dialog';
import { Alert, Input, PRIMARY, SECONDARY, ScrollRegion, Select } from '@yebo/ui/form';
import { useState } from 'react';
import { DANGER_BUTTON, Empty, ROW_ACTION } from '@/components/panel/kit';
import {
  BASIS_NAME,
  PRICE_NAME,
  basesOf,
  newRule,
  pairLabel,
  plain,
  pricesOf,
  rangeLabel,
  rangeUnit,
  ruleError,
  trimZeros,
  type RateForm,
  type RuleForm,
} from '@/lib/rate-draft';

const TH = 'px-3 py-2.5 text-left text-[0.8125rem] font-semibold text-ink-muted';
const TD = 'px-3 py-2.5 align-middle text-sm';

const step = (v: string, unit: string, exact: string) => (v === exact ? 'Exacto' : `${trimZeros(v)} ${unit}`);
const weightStep = (v: string) => step(v, 'kg', WEIGHT_STEPS[0]);
const volumeStep = (v: string) => step(v, 'm³', VOLUME_STEPS[0]);
const linearStep = (v: string) => step(v, 'm', LINEAR_STEPS[0]);
/** El peso no cuenta cuando se cobra solo el volumen o solo el largo. */
const weighs = (basis: ChargeBasis) => basis !== 'VOLUME' && basis !== 'LINEAR';

/** «Factor 6000 cm³ por kg · el total se redondea a S/ 0.10 · mínimo S/ 10.00». */
export function settingsSummary(v: RateVersion, service: RateService): string {
  return [
    v.volumetricFactor !== null && `factor ${v.volumetricFactor} cm³ por kg`,
    weighs(v.chargeBasis) && v.weightStep !== WEIGHT_STEPS[0] && `el peso sube a ${weightStep(v.weightStep)}`,
    BASES_WITH_VOLUME.includes(v.chargeBasis) &&
      v.volumeStep !== VOLUME_STEPS[0] &&
      `el volumen sube a ${volumeStep(v.volumeStep)}`,
    v.chargeBasis === 'LINEAR' &&
      v.linearStep !== LINEAR_STEPS[0] &&
      `el largo sube a ${linearStep(v.linearStep)}`,
    `el total se redondea a S/ ${v.amountStep}`,
    v.minCharge !== null && `mínimo por ${service === 'CARGO' ? 'pedido' : 'envío'} S/ ${v.minCharge}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function RulesTable({
  form,
  places,
  categories,
  label,
  badRule = null,
  onEdit,
}: {
  form: RateForm;
  places: ReadonlyMap<string, string>;
  categories: ReadonlyMap<string, string>;
  label: string;
  badRule?: number | null;
  onEdit?: (r: RuleForm) => void;
}) {
  const prices = pricesOf(form.basis);
  const unit = rangeUnit(form.basis);
  return (
    <ScrollRegion label={label}>
      <table className="w-full min-w-[40rem] border-collapse">
        <thead>
          <tr className="bg-canvas">
            {['Par', 'Categoría', 'Rango'].map((h) => (
              <th key={h} scope="col" className={TH}>
                {h}
              </th>
            ))}
            {prices.map((p) => (
              <th key={p} scope="col" className={`${TH} text-right`}>
                {PRICE_NAME[p]}
              </th>
            ))}
            <th scope="col" className={`${TH} text-right`}>
              Mínimo S/
            </th>
            {onEdit && (
              <th scope="col" className={TH}>
                <span className="sr-only">Acciones</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {form.rules.map((r, i) => {
            const pair = pairLabel(r, places);
            return (
              <tr
                key={r.key}
                className={`border-t border-divider ${badRule === i ? 'bg-danger-surface' : ''}`}
              >
                <th scope="row" className={`${TD} text-left font-semibold`}>
                  {pair}
                </th>
                <td className={TD}>
                  {r.category ? (categories.get(r.category) ?? 'Categoría archivada') : 'Todas'}
                </td>
                <td className={`${TD} whitespace-nowrap`}>{rangeLabel(r, unit)}</td>
                {prices.map((p) => (
                  <td key={p} className={`${TD} text-right whitespace-nowrap tabular-nums`}>
                    {plain(r.prices[p]) || 'Falta'}
                  </td>
                ))}
                <td className={`${TD} text-right tabular-nums`}>{plain(r.min) || '—'}</td>
                {onEdit && (
                  <td className={`${TD} text-right`}>
                    <button
                      type="button"
                      className={ROW_ACTION}
                      aria-label={`Editar la regla ${i + 1}: ${pair}, ${rangeLabel(r, unit)}`}
                      onClick={() => onEdit(r)}
                    >
                      Editar
                    </button>
                  </td>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollRegion>
  );
}

export function RateDraftForm({
  service,
  form,
  onChange,
  places,
  categories,
  badRule,
}: {
  service: RateService;
  form: RateForm;
  onChange: (f: RateForm) => void;
  places: Place[];
  categories: GoodsCategory[];
  badRule: number | null;
}) {
  const [editing, setEditing] = useState<RuleForm | null>(null);
  const set = (patch: Partial<RateForm>) => onChange({ ...form, ...patch });
  const names = new Map(places.map((p) => [p.id, p.name]));
  const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
  const withVolume = BASES_WITH_VOLUME.includes(form.basis);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <Select
          label="Cómo se cobra"
          value={form.basis}
          onChange={(e) => set({ basis: e.target.value as ChargeBasis })}
        >
          {basesOf(service).map((b) => (
            <option key={b} value={b}>
              {BASIS_NAME[b]}
            </option>
          ))}
        </Select>
        {form.basis === 'GREATER_OF' && (
          <Input
            label="Factor volumétrico (cm³ por kg)"
            inputMode="numeric"
            value={form.factor}
            onChange={(e) => set({ factor: e.target.value })}
            hint="Lo decide tu empresa: YEBO no propone ninguno. Se compara unidad por unidad."
          />
        )}
        {weighs(form.basis) && (
          <Select
            label="El peso sube a"
            value={form.weightStep}
            onChange={(e) => set({ weightStep: e.target.value as RateForm['weightStep'] })}
          >
            {WEIGHT_STEPS.map((s) => (
              <option key={s} value={s}>
                {weightStep(s)}
              </option>
            ))}
          </Select>
        )}
        {withVolume && form.basis !== 'GREATER_OF' && (
          <Select
            label="El volumen sube a"
            value={form.volumeStep}
            onChange={(e) => set({ volumeStep: e.target.value as RateForm['volumeStep'] })}
          >
            {VOLUME_STEPS.map((s) => (
              <option key={s} value={s}>
                {volumeStep(s)}
              </option>
            ))}
          </Select>
        )}
        {form.basis === 'LINEAR' && (
          <Select
            label="El largo sube a"
            value={form.linearStep}
            onChange={(e) => set({ linearStep: e.target.value as RateForm['linearStep'] })}
            hint="Se suma el largo de cada unidad: lo que ocupa en la cubierta."
          >
            {LINEAR_STEPS.map((s) => (
              <option key={s} value={s}>
                {linearStep(s)}
              </option>
            ))}
          </Select>
        )}
        <Select
          label="El total se redondea a"
          value={form.amountStep}
          onChange={(e) => set({ amountStep: e.target.value as RateForm['amountStep'] })}
        >
          {AMOUNT_STEPS.map((s) => (
            <option key={s} value={s}>
              S/ {s}
            </option>
          ))}
        </Select>
        <Input
          label={`Mínimo por ${service === 'CARGO' ? 'pedido' : 'envío'} (S/), opcional`}
          inputMode="decimal"
          value={form.min}
          onChange={(e) => set({ min: e.target.value })}
        />
      </div>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-semibold">Reglas</h3>
          <button type="button" className={SECONDARY} onClick={() => setEditing(newRule())}>
            Agregar regla
          </button>
        </div>
        <p className="text-sm text-ink-muted">
          Gana la más específica: par y categoría, par, categoría y, al final, la general. El rango incluye
          donde empieza y no donde termina.
          {form.basis === 'FIXED' &&
            ` El monto fijo es por cada categoría del ${service === 'CARGO' ? 'pedido, no por unidad' : 'envío, no por bulto'}.`}
        </p>
        {form.rules.length === 0 ? (
          <Empty>
            Aún no hay reglas. Agrega la primera; una para «todos los pares» sirve de precio general.
          </Empty>
        ) : (
          <RulesTable
            form={form}
            places={names}
            categories={categoryNames}
            label="Reglas del borrador"
            badRule={badRule}
            onEdit={setEditing}
          />
        )}
      </div>
      {editing && (
        <RuleDialog
          rule={editing}
          form={form}
          places={places}
          categories={categories}
          isNew={!form.rules.some((r) => r.key === editing.key)}
          onClose={() => setEditing(null)}
          onSave={(r) => {
            setEditing(null);
            const exists = form.rules.some((x) => x.key === r.key);
            set({ rules: exists ? form.rules.map((x) => (x.key === r.key ? r : x)) : [...form.rules, r] });
          }}
          onRemove={() => {
            setEditing(null);
            set({ rules: form.rules.filter((x) => x.key !== editing.key) });
          }}
        />
      )}
    </div>
  );
}

function RuleDialog({
  rule,
  form,
  places,
  categories,
  isNew,
  onClose,
  onSave,
  onRemove,
}: {
  rule: RuleForm;
  form: RateForm;
  places: Place[];
  categories: GoodsCategory[];
  isNew: boolean;
  onClose: () => void;
  onSave: (r: RuleForm) => void;
  onRemove: () => void;
}) {
  const [r, setR] = useState(rule);
  const [error, setError] = useState<string | null>(null);
  const set = (patch: Partial<RuleForm>) => setR((prev) => ({ ...prev, ...patch }));
  const unit = rangeUnit(form.basis);
  const options = (chosen: string) => (
    <>
      {chosen && !places.some((p) => p.id === chosen) && <option value={chosen}>Ubicación archivada</option>}
      {places.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </>
  );
  // Una categoría que no se recibe no se cotiza; si la regla ya la tenía, se muestra.
  const usable = categories.filter((c) => (!c.archived && c.accepted) || c.id === r.category);
  return (
    <Dialog title={isNew ? 'Agregar regla' : 'Editar regla'} onRequestClose={onClose} wide>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          const bad = ruleError(r, form);
          setError(bad);
          if (!bad) onSave(r);
        }}
      >
        {error && <Alert>{error}</Alert>}
        <div className="grid gap-4 sm:grid-cols-2">
          <Select label="Origen" value={r.origin} onChange={(e) => set({ origin: e.target.value })}>
            <option value="">Todos los pares</option>
            {options(r.origin)}
          </Select>
          <Select
            label="Destino"
            value={r.destination}
            onChange={(e) => set({ destination: e.target.value })}
          >
            <option value="">Todos los pares</option>
            {options(r.destination)}
          </Select>
          <Select label="Categoría" value={r.category} onChange={(e) => set({ category: e.target.value })}>
            <option value="">Todas</option>
            {usable.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {c.archived ? ' (archivada)' : c.accepted ? '' : ' (no se recibe)'}
              </option>
            ))}
          </Select>
          <div className="grid grid-cols-2 gap-4">
            <Input
              label={`Desde (${unit})`}
              inputMode="decimal"
              value={r.from}
              onChange={(e) => set({ from: e.target.value })}
            />
            <Input
              label={`Hasta (${unit})`}
              inputMode="decimal"
              value={r.to}
              onChange={(e) => set({ to: e.target.value })}
              hint="Vacío: sin fin."
            />
          </div>
          {pricesOf(form.basis).map((p) => (
            <Input
              key={p}
              label={PRICE_NAME[p]}
              inputMode="decimal"
              value={r.prices[p]}
              onChange={(e) => set({ prices: { ...r.prices, [p]: e.target.value } })}
              required
            />
          ))}
          <Input
            label="Mínimo (S/), opcional"
            inputMode="decimal"
            value={r.min}
            onChange={(e) => set({ min: e.target.value })}
          />
        </div>
        <div className="flex flex-wrap justify-end gap-3">
          {!isNew && (
            <button type="button" className={`${DANGER_BUTTON} mr-auto`} onClick={onRemove}>
              Quitar regla
            </button>
          )}
          <button type="button" className={SECONDARY} onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className={PRIMARY}>
            {isNew ? 'Agregar' : 'Aplicar'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
