'use client';

import { Logo } from '@yebo/ui/logo';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { SessionView } from '@/components/auth/session-view';
import { PanelSession, usePanel } from './panel-session';

type Section = {
  href: string;
  label: string;
  permission: string;
  /** Módulo que la empresa necesita además del permiso; con varios, basta uno (sin él, la sección no aparece). */
  module?: string | readonly string[];
  icon:
    | 'site'
    | 'pin'
    | 'agency'
    | 'fleet'
    | 'plan'
    | 'route'
    | 'fare'
    | 'trip'
    | 'schedule'
    | 'sell'
    | 'booking'
    | 'boarding'
    | 'departure'
    | 'settings'
    | 'rate'
    | 'warehouse'
    | 'receive'
    | 'search'
    | 'transfer'
    | 'deliver'
    | 'exception'
    | 'order'
    | 'approve';
  /** Grupo del carril (maquetas 7.5, 8.6, 9.6 y 10.5): la venta, las encomiendas, la carga, la operación diaria y la configuración de la empresa. */
  group: 'sales' | 'parcels' | 'cargo' | 'ops' | 'config';
};

/** Grupos del carril, en el orden en que se muestran. */
const GROUPS: readonly { id: Section['group']; label: string }[] = [
  { id: 'sales', label: 'Venta' },
  { id: 'parcels', label: 'Encomiendas' },
  { id: 'cargo', label: 'Carga' },
  { id: 'ops', label: 'Operación' },
  { id: 'config', label: 'Configuración' },
];

/** La carga general y la maquinaria usan CARGO; los vehículos, VEHICLE_TRANSPORT: cualquiera abre sus secciones. */
export const CARGO_MODULES = ['CARGO', 'VEHICLE_TRANSPORT'] as const;

/**
 * Secciones del carril, según el permiso (y el módulo) de cada una: sin enlaces a lo que no se puede usar. El orden
 * de esta lista decide la sección de inicio del panel; el carril las agrupa por `group`.
 */
export const SECTIONS: readonly Section[] = [
  { href: '/panel/sitio', label: 'Mi sitio', permission: 'site.manage', icon: 'site', group: 'config' },
  {
    href: '/panel/ubicaciones',
    label: 'Ubicaciones',
    permission: 'locations.manage',
    icon: 'pin',
    group: 'config',
  },
  {
    href: '/panel/agencias',
    label: 'Agencias',
    permission: 'agencies.manage',
    module: 'AGENCIES',
    icon: 'agency',
    group: 'config',
  },
  { href: '/panel/flota', label: 'Flota', permission: 'fleet.manage', icon: 'fleet', group: 'config' },
  { href: '/panel/planos', label: 'Planos', permission: 'layouts.manage', icon: 'plan', group: 'config' },
  {
    href: '/panel/embarque',
    label: 'Embarque',
    permission: 'boarding.manage',
    module: 'PASSENGERS',
    icon: 'boarding',
    group: 'ops',
  },
  // Salidas sin pasajes (Fases 9.8 y 10.5c): la salida y la llegada de los viajes, y la carga que llevan.
  {
    href: '/panel/salidas',
    label: 'Salidas',
    permission: 'boarding.manage',
    module: ['PARCELS', ...CARGO_MODULES],
    icon: 'departure',
    group: 'ops',
  },
  { href: '/panel/viajes', label: 'Viajes', permission: 'trips.manage', icon: 'trip', group: 'ops' },
  {
    href: '/panel/programaciones',
    label: 'Programaciones',
    permission: 'trips.manage',
    icon: 'schedule',
    group: 'ops',
  },
  { href: '/panel/rutas', label: 'Rutas', permission: 'routes.manage', icon: 'route', group: 'ops' },
  // Tarifas de pasajes (P101) y de vehículos (10.5e): sin ninguno de los dos módulos no aparece.
  {
    href: '/panel/tarifas',
    label: 'Tarifas',
    permission: 'fares.manage',
    module: ['PASSENGERS', 'VEHICLE_TRANSPORT'],
    icon: 'fare',
    group: 'ops',
  },
  {
    href: '/panel/vender',
    label: 'Vender',
    permission: 'bookings.manage',
    module: 'PASSENGERS',
    icon: 'sell',
    group: 'sales',
  },
  {
    href: '/panel/reservas',
    label: 'Reservas y boletos',
    permission: 'bookings.manage',
    module: 'PASSENGERS',
    icon: 'booking',
    group: 'sales',
  },
  {
    href: '/panel/ajustes-venta',
    label: 'Ajustes de venta',
    permission: 'bookings.configure',
    module: 'PASSENGERS',
    icon: 'settings',
    group: 'config',
  },
  // Encomiendas (Fase 9.6, maqueta aprobada)
  {
    href: '/panel/recibir',
    label: 'Recibir',
    permission: 'shipments.receive',
    module: 'PARCELS',
    icon: 'receive',
    group: 'parcels',
  },
  {
    href: '/panel/encomiendas',
    label: 'Encomiendas',
    permission: 'shipments.read',
    module: 'PARCELS',
    icon: 'search',
    group: 'parcels',
  },
  {
    href: '/panel/entregar',
    label: 'Entregar',
    permission: 'shipments.deliver',
    module: 'PARCELS',
    icon: 'deliver',
    group: 'parcels',
  },
  {
    href: '/panel/excepciones',
    label: 'Excepciones',
    permission: 'shipments.read',
    module: 'PARCELS',
    icon: 'exception',
    group: 'parcels',
  },
  {
    href: '/panel/traslados',
    label: 'Traslados',
    permission: 'shipments.read',
    module: 'PARCELS',
    icon: 'transfer',
    group: 'parcels',
  },
  {
    href: '/panel/tarifario',
    label: 'Tarifario',
    permission: 'rates.manage',
    // Los tarifarios de encomiendas y los de carga (10.5e).
    module: ['PARCELS', 'CARGO'],
    icon: 'rate',
    group: 'config',
  },
  {
    href: '/panel/almacenes',
    label: 'Almacenes',
    permission: 'shipments.read',
    module: 'PARCELS',
    icon: 'warehouse',
    group: 'config',
  },
  {
    href: '/panel/ajustes-encomiendas',
    label: 'Ajustes de encomiendas',
    permission: 'shipments.configure',
    module: 'PARCELS',
    icon: 'settings',
    group: 'config',
  },
  // Carga y vehículos (Fase 10.5, maqueta aprobada)
  {
    href: '/panel/nuevo-pedido',
    label: 'Nuevo pedido',
    permission: 'cargo.quote',
    module: CARGO_MODULES,
    icon: 'order',
    group: 'cargo',
  },
  {
    href: '/panel/pedidos',
    label: 'Pedidos',
    permission: 'cargo.read',
    module: CARGO_MODULES,
    icon: 'search',
    group: 'cargo',
  },
  {
    href: '/panel/por-aprobar',
    label: 'Por aprobar',
    permission: 'cargo.assignment.approve',
    module: CARGO_MODULES,
    icon: 'approve',
    group: 'cargo',
  },
  {
    href: '/panel/entregar-carga',
    label: 'Entregar carga',
    permission: 'cargo.deliver',
    module: CARGO_MODULES,
    icon: 'deliver',
    group: 'cargo',
  },
  {
    href: '/panel/ajustes-carga',
    label: 'Ajustes de carga',
    permission: 'cargo.configure',
    module: CARGO_MODULES,
    icon: 'settings',
    group: 'config',
  },
];

/** La persona puede usar la sección: tiene el permiso y la empresa, el módulo. */
export const canOpen = (
  s: Section,
  can: (permission: string) => boolean,
  hasModule: (module: string) => boolean,
) =>
  can(s.permission) &&
  (!s.module || (typeof s.module === 'string' ? hasModule(s.module) : s.module.some(hasModule)));

const ICON_PATHS: Record<Section['icon'], ReactNode> = {
  site: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 9h18M8 4v5" />
    </>
  ),
  pin: (
    <>
      <path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  agency: (
    <>
      <path d="M4 20V9l8-5 8 5v11" />
      <path d="M9 20v-6h6v6" />
      <path d="M3 20h18" />
    </>
  ),
  fleet: (
    <>
      <path d="M3 15l2-6h14l2 6" />
      <path d="M3 15h18v3H3z" />
      <circle cx="7.5" cy="18.5" r="1.5" />
      <circle cx="16.5" cy="18.5" r="1.5" />
    </>
  ),
  plan: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M8 7h3v3H8zM13 7h3v3h-3zM8 13h3v3H8zM13 13h3v3h-3z" />
    </>
  ),
  route: (
    <>
      <circle cx="6" cy="18" r="2" />
      <circle cx="18" cy="6" r="2" />
      <path d="M8 18h5a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h5" />
    </>
  ),
  trip: (
    <>
      <rect x="3" y="5" width="18" height="16" rx="2" />
      <path d="M3 10h18M8 3v4M16 3v4" />
    </>
  ),
  schedule: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
  sell: (
    <>
      <path d="M3 9V6h18v3a3 3 0 0 0 0 6v3H3v-3a3 3 0 0 0 0-6z" />
      <path d="M14 6v12" />
    </>
  ),
  boarding: (
    <>
      <path d="M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4" />
      <path d="m8 12 3 3 5-6" />
    </>
  ),
  departure: (
    <>
      <path d="M3 18c2 1.5 4 1.5 6 0s4-1.5 6 0 4 1.5 6 0" />
      <path d="m5 15 1.5-4h11L19 15" />
      <path d="M12 11V4l5 2.5-5 2" />
    </>
  ),
  booking: (
    <>
      <path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z" />
      <path d="M9 8h6M9 12h6" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
      <circle cx="16" cy="7" r="2" />
      <circle cx="8" cy="17" r="2" />
    </>
  ),
  // Tarifario: una etiqueta de precio (la caja es de Recibir).
  rate: (
    <>
      <path d="M20 12l-8 8-9-9V3h8z" />
      <circle cx="7.5" cy="7.5" r="1.5" />
    </>
  ),
  // Nuevo pedido de carga.
  order: <path d="M12 5v14M5 12h14" />,
  approve: (
    <>
      <path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" />
      <path d="M8.5 12l2.5 2.5 4.5-5" />
    </>
  ),
  receive: (
    <>
      <path d="M3 8l9-5 9 5v8l-9 5-9-5z" />
      <path d="M3 8l9 5 9-5M12 13v8" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-4-4" />
    </>
  ),
  transfer: (
    <>
      <path d="M2 6h11v10H2zM13 10h4l3 3v3h-7" />
      <circle cx="6" cy="18" r="2" />
      <circle cx="17" cy="18" r="2" />
    </>
  ),
  // Entregar: el paquete pasa a una mano.
  deliver: (
    <>
      <path d="M3 8l6-3.5L15 8v6l-6 3.5L3 14z" />
      <path d="M3 8l6 3.5L15 8M9 11.5V17.5" />
      <path d="M15 17h3l3-3" />
    </>
  ),
  // Excepciones: una alerta.
  exception: (
    <>
      <path d="M12 3l9.5 17h-19z" />
      <path d="M12 10v4M12 17.5v.01" />
    </>
  ),
  warehouse: (
    <>
      <path d="M3 21V9l9-6 9 6v12" />
      <path d="M8 21v-8h8v8M8 17h8" />
    </>
  ),
  fare: (
    <>
      <path d="M20 12l-8 8-9-9V3h8z" />
      <circle cx="7.5" cy="7.5" r="1.5" />
    </>
  ),
};

function SectionIcon({ name }: { name: Section['icon'] }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="size-5"
    >
      {ICON_PATHS[name]}
    </svg>
  );
}

/**
 * Panel de la empresa (Fase 5.4, maqueta aprobada): carril navy con las secciones y la sesión, superficie clara de
 * trabajo, como el panel de plataforma. En pantallas estrechas el carril se compacta en una banda con «Menú».
 */
export function PanelShell({ children }: { children: ReactNode }) {
  return (
    <div className="yebo-access min-h-dvh">
      <PanelSession
        checking={
          <p role="status" className="px-6 py-10 text-ink-muted">
            Comprobando tu sesión…
          </p>
        }
        signedOut={<SessionView company={null} state="signed-out" leaving={false} onSignOut={() => {}} />}
      >
        <Frame>{children}</Frame>
      </PanelSession>
    </div>
  );
}

function Frame({ children }: { children: ReactNode }) {
  const { company, can, hasModule, signOut, leaving } = usePanel();
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => setOpen(false), [path]);
  // Escanear boletos (maqueta 8.6), recibir un traslado (9.6) y cargar en el muelle (10.5) usan toda la pantalla del
  // celular: sin carril.
  if (/^\/panel\/((embarque\/[^/]+|traslados)\/escanear|salidas\/cargar)$/.test(path)) {
    return <div className="min-h-dvh bg-canvas text-ink">{children}</div>;
  }
  return (
    <div className="flex min-h-dvh flex-col bg-canvas text-ink lg:flex-row print:block print:bg-white">
      <aside
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            setOpen(false);
            toggle.current?.focus();
          }
        }}
        className="yebo-rail flex flex-col bg-rail print:hidden px-4 py-3 text-on-rail lg:sticky lg:top-0 lg:h-dvh lg:w-64 lg:shrink-0 lg:gap-6 lg:px-5 lg:py-6"
      >
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-col gap-1 px-2">
            <span className="truncate font-display text-[1.1875rem] font-extrabold tracking-[-0.02em]">
              {company.tenant.tradeName}
            </span>
            <span className="text-xs font-semibold text-on-rail-muted">Panel de la empresa</span>
          </div>
          <button
            ref={toggle}
            type="button"
            aria-expanded={open}
            aria-controls="panel-menu"
            onClick={() => setOpen((o) => !o)}
            className="flex min-h-11 items-center gap-2 rounded-[var(--radius-control)] px-3 text-[0.9375rem] font-semibold text-on-rail hover:bg-rail-track lg:hidden"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              aria-hidden="true"
              className="size-5"
            >
              {open ? <path d="M6 6l12 12M18 6 6 18" /> : <path d="M4 7h16M4 12h16M4 17h16" />}
            </svg>
            {open ? 'Cerrar menú' : 'Menú'}
          </button>
        </div>
        <div
          id="panel-menu"
          className={`${open ? 'flex' : 'hidden'} flex-col gap-4 pt-3 pb-1 lg:flex lg:min-h-0 lg:flex-1 lg:justify-between lg:gap-4 lg:p-0`}
        >
          {/* En ventanas bajas se desplazan las secciones: el pie («Cerrar sesión») queda siempre a la vista.
              El margen negativo deja sitio al anillo de foco, que el desplazamiento recortaría. */}
          <nav
            aria-label="Secciones del panel"
            className="flex flex-col gap-1 lg:-mx-1.5 lg:-my-1.5 lg:min-h-0 lg:overflow-y-auto lg:p-1.5"
          >
            {GROUPS.map((g) => {
              const items = SECTIONS.filter((s) => s.group === g.id && canOpen(s, can, hasModule));
              if (items.length === 0) return null;
              return (
                <div key={g.id} className="flex flex-col gap-1 pt-2 first:pt-0">
                  <span className="px-3 pt-1 pb-1 text-xs font-bold tracking-[0.04em] text-on-rail-muted uppercase">
                    {g.label}
                  </span>
                  {items.map((s) => {
                    const active =
                      path === s.href ||
                      path.startsWith(`${s.href}/`) ||
                      // Los boletos se ven desde una reserva; los manifiestos, desde el embarque.
                      (s.href === '/panel/reservas' && path === '/panel/boletos') ||
                      (s.href === '/panel/embarque' && path.startsWith('/panel/manifiestos/'));
                    return (
                      <Link
                        key={s.href}
                        href={s.href}
                        aria-current={active ? 'page' : undefined}
                        onClick={() => setOpen(false)}
                        className={`flex min-h-11 items-center gap-3 rounded-[var(--radius-control)] px-3 text-[0.9375rem] leading-5 ${
                          active
                            ? 'bg-rail-track font-semibold text-on-rail'
                            : 'font-medium text-on-rail-muted hover:text-on-rail'
                        }`}
                      >
                        <span className={active ? 'text-rail-accent' : undefined}>
                          <SectionIcon name={s.icon} />
                        </span>
                        {s.label}
                      </Link>
                    );
                  })}
                </div>
              );
            })}
          </nav>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-rail-track px-2 pt-4 lg:shrink-0">
            <Logo className="w-full text-xl text-on-rail" />
            {/* En otra pestaña: no interrumpe una edición sin guardar. */}
            <a
              href="/"
              target="_blank"
              rel="noopener"
              className="min-h-11 content-center text-sm font-semibold text-on-rail-muted underline underline-offset-4 hover:text-on-rail"
            >
              Ver el portal<span className="sr-only"> (en otra pestaña)</span>
            </a>
            <button
              type="button"
              onClick={() => void signOut()}
              disabled={leaving}
              aria-busy={leaving || undefined}
              className="min-h-11 text-sm font-semibold text-on-rail-muted underline underline-offset-4 hover:text-on-rail"
            >
              {leaving ? 'Cerrando sesión…' : 'Cerrar sesión'}
            </button>
          </div>
        </div>
      </aside>
      <main className="flex min-w-0 flex-1 flex-col">{children}</main>
    </div>
  );
}
