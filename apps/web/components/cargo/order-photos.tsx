'use client';

import type { CargoOrder } from '@yebo/contracts';
import { photoGroups } from '@/lib/cargo-delivery';
import { cargoApi } from '@/lib/panel-api';

/** Las fotos del pedido (10.5d): al cargar cada renglón y al entregar. Privadas: se piden con la sesión. */
export function OrderPhotos({ o, only }: { o: CargoOrder; only?: 'delivery' }) {
  const groups = photoGroups(o).filter((g) => only === undefined || g.title === 'Al entregar');
  return (
    <>
      {groups.map((g) => (
        <div key={g.title} className="flex flex-col gap-2">
          {only === undefined && <p className="text-sm text-ink-muted">{g.title}</p>}
          <ul aria-label={`Fotos. ${g.title}`} className="flex flex-wrap gap-2">
            {g.ids.map((id, i) => (
              <li key={id}>
                <a
                  href={cargoApi.photoUrl(o.id, id)}
                  target="_blank"
                  rel="noopener"
                  className="block overflow-hidden rounded-lg border border-control"
                >
                  <img
                    src={cargoApi.photoUrl(o.id, id)}
                    alt={`Foto ${i + 1} de ${g.ids.length} (se abre en otra pestaña)`}
                    loading="lazy"
                    className="size-20 bg-canvas object-cover"
                  />
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </>
  );
}
