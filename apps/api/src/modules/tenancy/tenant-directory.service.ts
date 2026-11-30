import { Injectable } from '@nestjs/common';
import { PlatformPrismaService } from '../../infrastructure/database/platform-prisma.service';
import type { ResolvedTenant } from './tenant-resolver.service';

/** Estados en los que una empresa hace operaciones comerciales nuevas (NEW_COMMERCIAL, multitenancy §5.2). */
const OPERATIVE = ['TRIAL', 'ACTIVE', 'PAST_DUE'] as const;

/**
 * Directorio de empresas para los jobs del worker que recorren todas (Fase 7.3b: generación de viajes). Lee `tenants`
 * con `yebo_platform` (solo lectura de esa tabla, sin saltar RLS); el trabajo dentro de cada empresa se hace después
 * con `yebo_app` y su tenant en el contexto.
 */
@Injectable()
export class TenantDirectoryService {
  constructor(private readonly platform: PlatformPrismaService) {}

  /** Empresas en TRIAL, ACTIVE o PAST_DUE, con lo que el contexto necesita de ellas. */
  async operative(): Promise<ResolvedTenant[]> {
    return this.list([...OPERATIVE]);
  }

  /**
   * Todas las empresas que aún pueden tener operación viva (Fase 8.2: vencer las retenciones también en una empresa
   * suspendida o vencida, para liberar su inventario). Las canceladas también: su periodo de cierre sigue abierto.
   */
  async all(): Promise<ResolvedTenant[]> {
    return this.list(null);
  }

  /** Razón social, nombre comercial y RUC de una empresa (cabecera del manifiesto, 8.5). */
  async legalIdentity(id: string): Promise<{ legalName: string; tradeName: string; taxId: string }> {
    return this.platform.client.tenant.findUniqueOrThrow({
      where: { id },
      select: { legalName: true, tradeName: true, taxId: true },
    });
  }

  private async list(statuses: (typeof OPERATIVE)[number][] | null): Promise<ResolvedTenant[]> {
    const rows = await this.platform.client.tenant.findMany({
      where: statuses ? { status: { in: statuses } } : {},
      orderBy: { id: 'asc' },
      select: { id: true, slug: true, tradeName: true, status: true, cancelledAt: true, timezone: true },
    });
    return rows.map((t) => ({
      id: t.id,
      slug: t.slug,
      tradeName: t.tradeName,
      status: t.status,
      cancelledAt: t.cancelledAt?.toISOString() ?? null,
      timezone: t.timezone,
    }));
  }
}
