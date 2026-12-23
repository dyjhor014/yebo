import { siteAssetUrl } from '@yebo/contracts';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PublicTracking } from '@/components/tracking/public-tracking';
import { resolveHost } from '@/lib/public-site';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const host = await resolveHost();
  const logo = host.kind === 'tenant' ? host.site.site.config.logoAssetId : null;
  return {
    title: host.kind === 'tenant' ? `Sigue tu envío · ${host.site.tenant.tradeName}` : 'Seguimiento · YEBO',
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
    ...(logo && { icons: { icon: siteAssetUrl(logo, 'favicon') } }),
  };
}

/** Seguimiento público en el dominio de la empresa (9.6d; F9-Q10): solo con el código. La misma página para encomiendas (YE) y carga (YC, 10.5d). */
export default async function Page() {
  const host = await resolveHost();
  if (host.kind !== 'tenant') notFound();
  const { tenant, site } = host.site;
  return (
    <PublicTracking
      company={tenant.tradeName}
      logo={site.config.logoAssetId && siteAssetUrl(site.config.logoAssetId)}
    />
  );
}
