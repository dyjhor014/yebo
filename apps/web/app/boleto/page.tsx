import { siteAssetUrl } from '@yebo/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PublicTicket } from '@/components/ticket/public-ticket';
import { resolveHost } from '@/lib/public-site';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const host = await resolveHost();
  const logo = host.kind === 'tenant' ? host.site.site.config.logoAssetId : null;
  return {
    title: host.kind === 'tenant' ? `Tu boleto · ${host.site.tenant.tradeName}` : 'Boleto · YEBO',
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
    ...(logo && { icons: { icon: siteAssetUrl(logo, 'favicon') } }),
  };
}

/** Boleto del pasajero en el dominio de la empresa (8.6b; P27). El token va en el fragmento: aquí no se conoce. */
export default async function Page() {
  const host = await resolveHost();
  if (host.kind !== 'tenant') notFound();
  const { tenant, site } = host.site;
  return (
    <PublicTicket
      company={tenant.tradeName}
      logo={site.config.logoAssetId && siteAssetUrl(site.config.logoAssetId)}
    />
  );
}
