import { Injectable } from '@nestjs/common';
import {
  packageLabel,
  parseShipmentCode,
  publicTrackingStatus,
  shipmentLabel,
  type PublicTracking,
  transferLabel,
  type TrackingResponse,
} from '@yebo/contracts';
import { ClsService } from 'nestjs-cls';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { tenantPhase } from '../access/tenant-operation';
import { FleetContext } from '../fleet/fleet-context';

const UUID = z.uuid();
/** Un código mal escrito y uno que no existe responden igual. */
export const TRACKING_NOT_FOUND = () =>
  new AppError('NOT_FOUND', 'No encontramos esa encomienda: revisa el código', 404);

/** Seguimiento (Fase 9.5; F9-Q10). Los eventos los escriben los triggers de la base; aquí solo se leen. */
@Injectable()
export class TrackingService {
  constructor(
    private readonly db: TenantDbService,
    private readonly cls: ClsService<RequestContextStore>,
    private readonly ctx: FleetContext,
  ) {}

  /** Historial interno, con los bultos, y los traslados que los llevaron. */
  async history(id: string): Promise<TrackingResponse> {
    const NOT_FOUND = () => new AppError('NOT_FOUND', 'Encomienda no encontrada', 404);
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    return this.db.transaction(async (tx) => {
      const s = await tx.shipment.findUnique({ where: { id }, select: { code: true } });
      if (!s) throw NOT_FOUND();
      const rows = await tx.trackingEvent.findMany({
        where: { shipmentId: id },
        orderBy: { seq: 'asc' },
        include: {
          package: { select: { seq: true } },
          warehouse: { select: { name: true } },
          location: { select: { name: true } },
        },
      });
      const events = rows.map((e) => {
        const status = e.packageStatus ?? e.shipmentStatus;
        if (!status) throw new Error('Un evento tiene su estado');
        return {
          seq: e.seq,
          packageLabel: e.package ? packageLabel(s.code, e.package.seq) : null,
          status,
          warehouseName: e.warehouse?.name ?? null,
          city: e.location?.name ?? null,
          occurredAt: e.occurredAt.toISOString(),
        };
      });
      // Los que lo llevan o lo llevaron: sin los anulados ni los bultos que se quitaron de la carga.
      const mine = { package: { shipmentId: id }, status: { not: 'CANCELLED' as const } };
      const transfers = await tx.shipmentTransfer.findMany({
        where: { status: { not: 'CANCELLED' }, items: { some: mine } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          code: true,
          status: true,
          carrier: true,
          dispatchedAt: true,
          closedAt: true,
          origin: { select: { name: true } },
          destination: { select: { name: true } },
          trip: { select: { code: true } },
          items: { where: mine, select: { id: true } },
        },
      });
      return {
        events,
        transfers: transfers.map((x) => ({
          id: x.id,
          label: transferLabel(x.code),
          status: x.status,
          originName: x.origin.name,
          destinationName: x.destination.name,
          tripCode: x.trip?.code ?? null,
          carrier: x.carrier,
          packages: x.items.length,
          dispatchedAt: x.dispatchedAt?.toISOString() ?? null,
          closedAt: x.closedAt?.toISOString() ?? null,
        })),
      };
    });
  }

  /** Solo con el código. La empresa es la del dominio. */
  async track(raw: string): Promise<PublicTracking> {
    const tenant = this.cls.get('tenant');
    if (!tenant) throw new Error('TenantHostGuard no fijó el tenant');
    // El seguimiento sigue con la empresa suspendida o en cierre (multitenancy §5); cerrada, no.
    if (tenantPhase(tenant, this.ctx.now()) === 'CANCELLED_CLOSED') throw TRACKING_NOT_FOUND();
    const code = parseShipmentCode(raw);
    if (!code) throw TRACKING_NOT_FOUND();
    return this.db.transaction(async (tx) => {
      // Selección explícita: ni nombres, ni documentos, ni contenido, ni valor salen de la base.
      const s = await tx.shipment.findUnique({
        where: { tenantId_code: { tenantId: this.ctx.tenantId(), code } },
        select: {
          id: true,
          status: true,
          requirePinSnapshot: true,
          origin: { select: { location: { select: { name: true } } } },
          destination: {
            select: { name: true, address: true, phones: true, location: { select: { name: true } } },
          },
        },
      });
      if (!s) throw TRACKING_NOT_FOUND();
      const rows = await tx.trackingEvent.findMany({
        where: { shipmentId: s.id, packageId: null },
        orderBy: { seq: 'asc' },
        select: { shipmentStatus: true, occurredAt: true, location: { select: { name: true } } },
      });
      const events: PublicTracking['events'] = [];
      rows.forEach((e, i) => {
        if (!e.shipmentStatus) return;
        const status = publicTrackingStatus(e.shipmentStatus, i === 0);
        const city = status === 'IN_REVIEW' ? null : (e.location?.name ?? null);
        events.push({ status, city, at: e.occurredAt.toISOString() });
      });
      return {
        label: shipmentLabel(code),
        companyName: tenant.tradeName,
        status: publicTrackingStatus(s.status, rows.length === 1),
        originCity: s.origin.location.name,
        destinationCity: s.destination.location.name,
        requiresPin: s.requirePinSnapshot,
        pickup:
          s.status === 'READY_FOR_PICKUP'
            ? {
                branchName: s.destination.name,
                address: s.destination.address,
                phones: PHONES.parse(s.destination.phones),
              }
            : null,
        events,
      };
    });
  }
}

const PHONES = z.array(z.string()).catch([]);
