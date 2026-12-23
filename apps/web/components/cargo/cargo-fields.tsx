'use client';

import {
  CARGO_ITEM_KIND_NAME,
  CARGO_MAX_QUANTITY,
  isVehicleKind,
  type CargoDesk,
  type CargoDeskBranch,
  type CargoItemKind,
} from '@yebo/contracts';
import { Alert, Input, Select } from '@yebo/ui/form';
import type { ReactNode } from 'react';
import { needsSides, usualClass, type ItemDraft, type RouteDraft } from '@/lib/cargo-draft';
import { className } from '@/lib/cargo-format';
import { originsFor } from '@/lib/shipment-draft';

/** Campos que comparten el pedido nuevo y la venta rápida (Fase 10.5a, maqueta aprobada). */

const branchName = (b: CargoDeskBranch) => `${b.name} · ${b.locationName}`;

/** El canal, en la cabecera: solo si la persona atiende en más de uno. */
export function ChannelSelect({
  desk,
  value,
  onChange,
}: {
  desk: CargoDesk;
  value: string;
  onChange: (id: string) => void;
}) {
  if (desk.channels.length < 2) return null;
  return (
    <div className="w-72 max-w-full">
      <Select label="Canal" value={value} onChange={(e) => onChange(e.target.value)}>
        {desk.channels.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </Select>
    </div>
  );
}

export function RouteFields({
  desk,
  r,
  onChange,
}: {
  desk: CargoDesk;
  r: RouteDraft;
  onChange: (patch: Partial<RouteDraft>) => void;
}) {
  const origins = originsFor(desk, r.channelId);
  return (
    <>
      {origins.length === 0 && (
        <Alert>La sucursal de este mostrador no recibe carga: elige otro canal.</Alert>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Select
          label="Sale de"
          value={r.originId}
          onChange={(e) =>
            onChange({
              originId: e.target.value,
              destinationId: r.destinationId === e.target.value ? '' : r.destinationId,
            })
          }
          required
        >
          {!r.originId && <option value="">Elige</option>}
          {origins.map((b) => (
            <option key={b.id} value={b.id}>
              {branchName(b)}
            </option>
          ))}
        </Select>
        <Select
          label="Llega a"
          value={r.destinationId}
          onChange={(e) => onChange({ destinationId: e.target.value })}
          required
        >
          {!r.destinationId && <option value="">Elige</option>}
          {desk.destinations
            .filter((b) => b.id !== r.originId)
            .map((b) => (
              <option key={b.id} value={b.id}>
                {branchName(b)}
              </option>
            ))}
        </Select>
      </div>
    </>
  );
}

type ItemProps = {
  item: ItemDraft;
  kinds: readonly CargoItemKind[];
  classes: readonly string[];
  onChange: (patch: Partial<ItemDraft>) => void;
};

/** Cambiar de tipo propone su clase de tarifa; lo escrito se conserva. */
function KindSelect({ item, kinds, classes, onChange }: ItemProps) {
  return (
    <Select
      label="Tipo"
      value={item.kind}
      onChange={(e) => {
        const kind = e.target.value as CargoItemKind;
        onChange({ kind, priceClass: usualClass(kind, classes) });
      }}
    >
      {kinds.map((k) => (
        <option key={k} value={k}>
          {CARGO_ITEM_KIND_NAME[k]}
        </option>
      ))}
    </Select>
  );
}

function ClassSelect({ item, classes, onChange }: Omit<ItemProps, 'kinds'>) {
  return (
    <Select
      label="Clase de tarifa"
      value={item.priceClass}
      onChange={(e) => onChange({ priceClass: e.target.value })}
      required
    >
      {!item.priceClass && <option value="">Elige</option>}
      {/* El trayecto cambió y esa clase ya no tiene tarifa: se sigue viendo lo elegido. */}
      {item.priceClass && !classes.includes(item.priceClass) && (
        <option value={item.priceClass}>{className(item.priceClass)} (sin tarifa)</option>
      )}
      {classes.map((c) => (
        <option key={c} value={c}>
          {className(c)}
        </option>
      ))}
    </Select>
  );
}

function VehicleFields({ item, onChange }: Pick<ItemProps, 'item' | 'onChange'>) {
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      {(
        [
          ['plate', 'Placa', 12],
          ['brand', 'Marca', 40],
          ['model', 'Modelo', 40],
          ['color', 'Color', 40],
        ] as const
      ).map(([k, label, max]) => (
        <Input
          key={k}
          label={label}
          value={item[k]}
          onChange={(e) => onChange({ [k]: k === 'plate' ? e.target.value.toUpperCase() : e.target.value })}
          required
          maxLength={max}
          autoComplete="off"
          spellCheck={false}
        />
      ))}
    </div>
  );
}

function SizeFields({ item, onChange }: Pick<ItemProps, 'item' | 'onChange'>) {
  const vehicle = isVehicleKind(item.kind);
  return (
    <div className={`grid grid-cols-2 items-end gap-4 ${vehicle ? 'lg:grid-cols-4' : 'lg:grid-cols-5'}`}>
      {!vehicle && (
        <Input
          label="Cantidad"
          type="number"
          min={1}
          max={CARGO_MAX_QUANTITY}
          value={item.quantity}
          onChange={(e) => onChange({ quantity: e.target.value })}
          required
        />
      )}
      <Input
        label="Peso por unidad (kg)"
        inputMode="decimal"
        value={item.weight}
        onChange={(e) => onChange({ weight: e.target.value })}
        required
        autoComplete="off"
      />
      {(
        [
          ['length', 'Largo (m)'],
          ['width', 'Ancho (m)'],
          ['height', 'Alto (m)'],
        ] as const
      ).map(([k, label]) => (
        <Input
          key={k}
          label={label}
          inputMode="decimal"
          value={item[k]}
          onChange={(e) => onChange({ [k]: e.target.value })}
          required={needsSides(item.kind)}
          autoComplete="off"
        />
      ))}
    </div>
  );
}

/** Un vehículo en la venta rápida: lo justo para cobrarlo y ubicarlo. */
export function QuickVehicleFields(props: ItemProps) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <KindSelect {...props} />
        <ClassSelect {...props} />
      </div>
      <VehicleFields {...props} />
      <SizeFields {...props} />
    </>
  );
}

/** Un renglón del pedido. */
export function ItemFields({
  categories,
  children,
  ...props
}: ItemProps & { categories: CargoDesk['categories']; children?: ReactNode }) {
  const { item, onChange } = props;
  const vehicle = isVehicleKind(item.kind);
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <KindSelect {...props} />
        {vehicle ? (
          <ClassSelect {...props} />
        ) : (
          <Select
            label="Categoría"
            value={item.category}
            onChange={(e) => onChange({ category: e.target.value })}
          >
            <option value="">Sin categoría</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id} disabled={!c.accepted}>
                {c.accepted ? c.name : `${c.name} (no se recibe)`}
              </option>
            ))}
          </Select>
        )}
        <Input
          label={vehicle ? 'Descripción (opcional)' : 'Descripción'}
          value={item.description}
          onChange={(e) => onChange({ description: e.target.value })}
          required={!vehicle}
          maxLength={200}
          autoComplete="off"
        />
      </div>
      {vehicle && <VehicleFields {...props} />}
      <SizeFields {...props} />
      {vehicle && (
        <details>
          <summary className="min-h-11 cursor-pointer content-center text-sm font-semibold">
            VIN y tarjeta de propiedad (opcionales)
          </summary>
          <div className="grid gap-4 pt-2 sm:grid-cols-2">
            <Input
              label="VIN, 17 caracteres"
              value={item.vin}
              onChange={(e) => onChange({ vin: e.target.value.toUpperCase() })}
              maxLength={17}
              autoComplete="off"
              spellCheck={false}
            />
            <Input
              label="Tarjeta de propiedad"
              value={item.card}
              onChange={(e) => onChange({ card: e.target.value })}
              maxLength={30}
              autoComplete="off"
              spellCheck={false}
            />
          </div>
        </details>
      )}
      {children}
    </>
  );
}
