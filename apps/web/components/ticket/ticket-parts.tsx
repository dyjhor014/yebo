import type { TicketFace } from '@yebo/contracts';
import { useMemo, type ReactNode } from 'react';
import { qrPath } from '@/lib/qr';
import { ticketStatus } from '@/lib/ticket-format';

/** Piezas del boleto (8.6b, maqueta aprobada). Colores de la marca fijos: es un impreso, no cambia con el modo oscuro. */

export const EXACT = '[print-color-adjust:exact]';
export const MUTED = 'text-[#4a5560]';
export const LINE = 'border-[#cbd3d6]';

/** QR negro sobre blanco con su margen. El tamaño lo da `className`; sin QR, dice que ya no sirve para embarcar. */
export function Qr({
  value,
  className,
  label = 'Código QR para el embarque',
}: {
  value: string | null;
  className: string;
  label?: string;
}) {
  const qr = useMemo(() => (value === null ? null : qrPath(value)), [value]);
  if (!qr) {
    return (
      <span
        className={`flex items-center justify-center bg-white p-4 text-center text-sm font-semibold text-[#101d2b] ${className}`}
      >
        Ya no sirve para embarcar
      </span>
    );
  }
  return (
    <svg
      viewBox={`0 0 ${qr.size} ${qr.size}`}
      role="img"
      aria-label={label}
      shapeRendering="crispEdges"
      className={`block ${className}`}
    >
      <path d={`M0 0h${qr.size}v${qr.size}H0z`} fill="#ffffff" />
      <path d={qr.path} fill="#000000" />
    </svg>
  );
}

/** Logotipo con el isotipo oficial sin modificar. En las térmicas, todo en negro (el color se imprime mal). */
export function BrandLogo({
  size,
  name,
  slogan,
  mono = false,
}: {
  /** Alto del isotipo, en px. */
  size: number;
  name: string;
  /** Color del eslogan; sin él, no se muestra. */
  slogan?: string;
  mono?: boolean;
}) {
  return (
    <span className="inline-flex shrink-0 items-center" style={{ gap: size * 0.2 }}>
      <img
        src="/brand/yebo-isotipo.svg"
        alt=""
        width={240}
        height={200}
        style={{ height: size, width: 'auto', filter: mono ? 'brightness(0)' : undefined }}
      />
      <span className="flex flex-col">
        <span
          className="font-display leading-[1.05] font-extrabold tracking-[-0.045em]"
          style={{ fontSize: size * 0.68, color: name }}
        >
          YEBO
        </span>
        {slogan && (
          <span
            className="leading-tight font-semibold whitespace-nowrap"
            style={{ fontSize: size * 0.27, color: slogan }}
          >
            Movemos conexiones.
          </span>
        )}
      </span>
    </span>
  );
}

/** La empresa: su logo (sobre blanco, para que se lea el que sea) y su nombre. */
export function Operator({
  t,
  logo,
  className = '',
}: {
  t: TicketFace;
  logo: string | null;
  className?: string;
}) {
  return (
    <span className={`inline-flex min-w-0 items-center gap-2.5 ${className}`}>
      {logo && (
        // Logo ya recodificado por la API; sin optimización de imagen de Next.
        <img
          src={logo}
          alt=""
          className="h-9 w-auto max-w-[7rem] shrink-0 rounded-lg bg-white object-contain p-1"
        />
      )}
      <span className="min-w-0 font-display leading-tight font-bold break-words">{t.company.tradeName}</span>
    </span>
  );
}

export function Pill({ t }: { t: TicketFace }) {
  const active =
    !t.tripCancelled && (t.status === 'ISSUED' || t.status === 'BOARDED' || t.status === 'CHECKED_IN');
  return (
    <span
      className={`rounded-full px-3.5 py-1.5 font-display text-[0.8125rem] leading-tight font-extrabold whitespace-nowrap ${
        active ? 'bg-[#c5f36b] text-[#101d2b]' : 'border border-white bg-[#101d2b] text-white'
      }`}
    >
      {ticketStatus(t)}
    </span>
  );
}

export function Field({
  label,
  children,
  large = false,
  className = '',
}: {
  label: string;
  children: ReactNode;
  large?: boolean;
  className?: string;
}) {
  return (
    <div className={`flex min-w-0 flex-col gap-0.5 ${className}`}>
      <dt className={`text-[0.8125rem] leading-tight font-semibold ${MUTED}`}>{label}</dt>
      <dd
        className={`font-display leading-tight font-bold break-words ${large ? 'text-lg' : 'text-[0.9375rem]'}`}
      >
        {children}
      </dd>
    </div>
  );
}

/** Nombres de parada largos: letra menor para que quepan sin cortarse. */
export const citySize = (names: string[], sizes: [string, string, string]): string => {
  const longest = Math.max(...names.map((n) => n.length));
  return longest <= 14 ? sizes[0] : longest <= 26 ? sizes[1] : sizes[2];
};

export function RouteArrow() {
  return (
    <svg
      viewBox="0 0 300 24"
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
      fill="none"
      className="h-6 w-full min-w-10"
    >
      <circle cx="10" cy="12" r="8" fill="#101d2b" />
      <path d="M26 12H274" stroke="#16c7b2" strokeWidth="4" strokeLinecap="round" strokeDasharray="1 12" />
      <circle cx="150" cy="12" r="7" fill="#16c7b2" />
      <path
        d="M276 3l12 9-12 9"
        stroke="#16c7b2"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
