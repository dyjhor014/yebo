'use client';

import { GoodsCategoryCodeSchema, type GoodsCategory } from '@yebo/contracts';
import { Dialog } from '@yebo/ui/dialog';
import { Alert, Input, SECONDARY, ScrollRegion } from '@yebo/ui/form';
import { useState } from 'react';
import {
  CARD,
  CARD_TITLE,
  Check,
  Chip,
  DialogActions,
  Empty,
  ROW_ACTION,
  useSubmit,
} from '@/components/panel/kit';
import { ratesApi } from '@/lib/panel-api';
import { errorMessage } from '@/lib/site-api';

const TH = 'px-3 py-2.5 text-left text-[0.8125rem] font-semibold text-ink-muted';
const TD = 'px-3 py-2.5 align-middle text-sm';

/** Categorías de mercancía (F9-Q15): qué se recibe y qué no lo decide la empresa. */
export function GoodsCategories({
  categories,
  onChanged,
}: {
  categories: GoodsCategory[];
  onChanged: (message: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState<{ item: GoodsCategory | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const toggle = async (c: GoodsCategory) => {
    setBusy(c.id);
    setError(null);
    try {
      await (c.archived ? ratesApi.restoreCategory(c.id) : ratesApi.archiveCategory(c.id));
      await onChanged(`${c.name} ${c.archived ? 'restaurada' : 'archivada'}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section aria-labelledby="gc" className={CARD}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="gc" className={CARD_TITLE}>
          Categorías de mercancía
        </h2>
        <button type="button" className={SECONDARY} onClick={() => setEditing({ item: null })}>
          Agregar categoría
        </button>
      </div>
      <p className="text-sm text-ink-muted">
        Una que no se recibe aparece al recibir solo para avisar: no se cotiza ni se acepta.
      </p>
      {error && <Alert>{error}</Alert>}
      {categories.length === 0 ? (
        <Empty>Aún no hay categorías. No son obligatorias: sin ellas, todo usa el precio general.</Empty>
      ) : (
        <ScrollRegion label="Categorías de mercancía">
          <table className="w-full min-w-[34rem] border-collapse">
            <thead>
              <tr className="bg-canvas">
                {['Categoría', 'Código', 'Se recibe'].map((h) => (
                  <th key={h} scope="col" className={TH}>
                    {h}
                  </th>
                ))}
                <th scope="col" className={TH}>
                  <span className="sr-only">Acciones</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {categories.map((c) => (
                <tr key={c.id} className="border-t border-divider">
                  <th scope="row" className={`${TD} text-left font-semibold`}>
                    {c.name}
                  </th>
                  <td className={TD}>{c.code}</td>
                  <td className={TD}>
                    {c.archived ? (
                      <Chip tone="none">Archivada</Chip>
                    ) : (
                      <Chip tone={c.accepted ? 'ok' : 'bad'}>{c.accepted ? 'Sí' : 'No'}</Chip>
                    )}
                  </td>
                  <td className={`${TD} text-right whitespace-nowrap`}>
                    {!c.archived && (
                      <button
                        type="button"
                        className={ROW_ACTION}
                        aria-label={`Editar ${c.name}`}
                        onClick={() => setEditing({ item: c })}
                      >
                        Editar
                      </button>
                    )}
                    <button
                      type="button"
                      className={ROW_ACTION}
                      disabled={busy === c.id}
                      aria-label={`${c.archived ? 'Restaurar' : 'Archivar'} ${c.name}`}
                      onClick={() => void toggle(c)}
                    >
                      {c.archived ? 'Restaurar' : 'Archivar'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollRegion>
      )}
      {editing && (
        <CategoryDialog
          item={editing.item}
          onClose={() => setEditing(null)}
          onSaved={async (name) => {
            setEditing(null);
            await onChanged(`Categoría ${name} guardada`);
          }}
        />
      )}
    </section>
  );
}

function CategoryDialog({
  item,
  onClose,
  onSaved,
}: {
  item: GoodsCategory | null;
  onClose: () => void;
  onSaved: (name: string) => Promise<void>;
}) {
  const [name, setName] = useState(item?.name ?? '');
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(item?.accepted ?? true);
  const { busy, error, submit } = useSubmit(onSaved);
  const save = submit(() =>
    item
      ? ratesApi.updateCategory(item.id, { name, accepted })
      : ratesApi.createCategory({ code, name, accepted }),
  );
  return (
    <Dialog
      title={item ? `Editar ${item.name}` : 'Agregar categoría'}
      description={item ? `${item.code} (no cambia).` : 'El código no cambia después.'}
      onRequestClose={onClose}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          const parsed = item ? null : GoodsCategoryCodeSchema.safeParse(code);
          const bad =
            parsed && !parsed.success ? (parsed.error.issues[0]?.message ?? 'Revisa el código') : null;
          setCodeError(bad);
          if (bad) {
            e.preventDefault();
            return;
          }
          void save(e);
        }}
      >
        {error && <Alert>{error}</Alert>}
        <Input
          label="Nombre"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          minLength={2}
          maxLength={80}
        />
        {!item && (
          <Input
            label="Código"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase().replace(/\s/g, '_').slice(0, 24))}
            required
            autoComplete="off"
            error={codeError}
            hint="Por ejemplo, SOBRE o ELECTRONICO."
          />
        )}
        <Check label="Se recibe" checked={accepted} onChange={setAccepted} />
        <DialogActions
          busy={busy}
          label={item ? 'Guardar cambios' : 'Agregar categoría'}
          onCancel={onClose}
        />
      </form>
    </Dialog>
  );
}
