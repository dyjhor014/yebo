import { randomInt, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  TRANSFERS_LIMIT,
  TRANSFER_MAX_PACKAGES,
  TRANSFER_OPEN_STATUSES,
  packageLabel,
  parsePackageLabel,
  transferLabel,
  type IncidentKind,
  type MeasurePackageRequest,
  type PackageStatus,
  type ReceivePackageRequest,
  type Transfer,
  type TransferDeskTrip,
  type TransferRequest,
  type TransferSummary,
  type TransferStatus,
  type TransfersQuery,
  type TransferHold,
} from '@yebo/contracts';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';
import { InventoryService } from '../inventory/inventory.service';
import { localToInstant } from '../trips/local-time';
import { BRANCH_SELECT, toBranch } from './shipment-branch';
import { WAREHOUSE_SELECT, WarehousesService, toWarehouseRef } from './warehouses.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Traslado no encontrado', 404);
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const HOLD_DIMENSIONS = ['WEIGHT_KG', 'VOLUME_M3', 'UNITS'];

const SUMMARY = {
  origin: { select: WAREHOUSE_SELECT },
  destination: { select: WAREHOUSE_SELECT },
  trip: {
    select: {
      id: true,
      code: true,
      vehicle: { select: { code: true } },
      stops: { select: { seq: true, plannedDepartureAt: true, location: { select: { name: true } } } },
    },
  },
  _count: { select: { items: true } },
} as const satisfies Prisma.ShipmentTransferInclude;
const FULL = {
  ...SUMMARY,
  items: {
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    include: {
      package: {
        include: {
          shipment: { select: { id: true, code: true, destination: { select: BRANCH_SELECT } } },
        },
      },
    },
  },
} as const satisfies Prisma.ShipmentTransferInclude;
type SummaryRow = Prisma.ShipmentTransferGetPayload<{ include: typeof SUMMARY }>;
type FullRow = Prisma.ShipmentTransferGetPayload<{ include: typeof FULL }>;

type Locked = {
  id: string;
  code: string;
  status: TransferStatus;
  originWarehouseId: string;
  destinationWarehouseId: string;
  tripId: string | null;
  fromSeq: number | null;
  toSeq: number | null;
  zoneCode: string | null;
};
type PackageRow = { id: string; shipmentId: string; seq: number; code: string; status: PackageStatus };

/**
 * Traslados de bultos entre almacenes (Fase 9.3, capa L3; main-flows F4; F9-Q8, Q12 y Q13).
 * Orden de candados, el mismo en todas las operaciones y en la salida del viaje: viaje → traslados (por id) → envíos (por
 * id) → bultos → contadores de la bodega (el motor). La base comprueba al cerrar que el bulto esté donde dicen sus
 * traslados y que lo listo o en camino ocupe la bodega.
 */
@Injectable()
export class TransfersService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly inventory: InventoryService,
    private readonly warehouses: WarehousesService,
  ) {}

  async list(q: TransfersQuery): Promise<TransferSummary[]> {
    const { state, warehouseId, ...rest } = q;
    const where: Prisma.ShipmentTransferWhereInput = {
      ...rest,
      ...(state && {
        status:
          state === 'OPEN' ? { in: [...TRANSFER_OPEN_STATUSES] } : { notIn: [...TRANSFER_OPEN_STATUSES] },
      }),
      ...(warehouseId && {
        OR: [{ originWarehouseId: warehouseId }, { destinationWarehouseId: warehouseId }],
      }),
    };
    const rows = await this.db.transaction((tx) =>
      tx.shipmentTransfer.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: TRANSFERS_LIMIT,
        include: SUMMARY,
      }),
    );
    return rows.map(toSummary);
  }

  async get(id: string): Promise<Transfer> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    return this.db.transaction((tx) => this.view(tx, id));
  }

  /** Viajes abiertos con alguna salida ese día, con sus bodegas y lo libre por tramo. */
  async deskTrips(date: string): Promise<TransferDeskTrip[]> {
    const tz = this.ctx.timeZone();
    const from = localToInstant(`${date}T00:00`, tz);
    const to = new Date(localToInstant(`${date}T23:59`, tz).getTime() + 60_000);
    const rows = await this.db.transaction((tx) =>
      tx.trip.findMany({
        where: {
          status: { in: ['OPEN_FOR_SALE', 'DEPARTED'] },
          stops: { some: { plannedDepartureAt: { gte: from, lt: to } } },
        },
        orderBy: [{ plannedDepartureAt: 'asc' }, { code: 'asc' }],
        take: 100,
        select: {
          id: true,
          code: true,
          route: { select: { name: true } },
          vehicle: { select: { code: true, name: true } },
          version: { select: { zones: { where: { kind: 'HOLD' }, select: { code: true, name: true } } } },
          stops: {
            orderBy: { seq: 'asc' },
            select: {
              seq: true,
              actualDepartureAt: true,
              plannedDepartureAt: true,
              location: { select: { name: true } },
            },
          },
        },
      }),
    );
    const out: TransferDeskTrip[] = [];
    for (const t of rows) {
      const { pools } = await this.inventory.availability(t.id);
      out.push({
        id: t.id,
        code: t.code,
        routeName: t.route.name,
        vehicle: t.vehicle,
        stops: t.stops.map((s) => ({
          seq: s.seq,
          name: s.location.name,
          departedAt: s.actualDepartureAt?.toISOString() ?? null,
          plannedDepartureAt: s.plannedDepartureAt?.toISOString() ?? null,
        })),
        holds: (t.version?.zones ?? []).map((z) => ({
          zoneCode: z.code,
          name: z.name,
          pools: pools
            .filter((p) => p.zoneCode === z.code && HOLD_DIMENSIONS.includes(p.dimension))
            .map(({ dimension, capacity, free }) => ({ dimension, capacity, free })),
        })),
      });
    }
    return out;
  }

  async create(input: TransferRequest): Promise<Transfer> {
    const id = randomUUID();
    const actor = this.ctx.actor();
    try {
      return await this.db.transaction(async (tx) => {
        const data = await this.planned(tx, input);
        await tx.shipmentTransfer.create({
          data: {
            id,
            tenantId: this.ctx.tenantId(),
            code: Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(32)]).join(''),
            ...data,
            createdByKind: actor.kind,
            createdById: actor.id,
          },
          select: { id: true },
        });
        return this.view(tx, id);
      });
    } catch (e) {
      if (isUnique(e)) throw conflict('No se pudo generar el código del traslado: vuelve a intentarlo');
      throw e;
    }
  }

  /** Cambia los datos de un borrador. El origen no cambia si ya tiene carga. */
  async update(id: string, input: TransferRequest): Promise<Transfer> {
    return this.db.transaction(async (tx) => {
      const data = await this.planned(tx, input);
      const t = await this.lock(tx, id, ['DRAFT']);
      await this.assertOrigin(tx, t);
      if (
        data.originWarehouseId !== t.originWarehouseId &&
        (await tx.shipmentTransferItem.count({ where: { transferId: id } })) > 0
      ) {
        throw conflict('Quita la carga antes de cambiar el almacén de origen');
      }
      await tx.shipmentTransfer.update({ where: { id }, data, select: { id: true } });
      return this.view(tx, id);
    });
  }

  /** Escanea: un bulto o, con el código del envío, todos los suyos que estén en el origen y libres. */
  async load(id: string, scanned: string): Promise<Transfer> {
    const label = readLabel(scanned);
    try {
      return await this.db.transaction(async (tx) => {
        const t = await this.lock(tx, id, ['DRAFT']);
        await this.assertOrigin(tx, t);
        // El envío, bloqueado: no se entrega (9.4) mientras se carga.
        await tx.$queryRaw`SELECT 1 FROM shipments WHERE code = ${label.code} FOR UPDATE`;
        const found = await tx.shipmentPackage.findMany({
          where: {
            shipment: { code: label.code },
            ...(label.seq === null ? {} : { seq: label.seq }),
          },
          orderBy: { id: 'asc' },
          select: {
            id: true,
            seq: true,
            status: true,
            currentWarehouseId: true,
            transferItems: {
              where: { closedAt: null },
              select: { transferId: true, transfer: { select: { code: true } } },
            },
          },
        });
        if (found.length === 0) throw new AppError('NOT_FOUND', 'Ese bulto no existe', 404);
        const free = found.filter(
          (p) => p.currentWarehouseId === t.originWarehouseId && p.transferItems.length === 0,
        );
        const mine = found.filter((p) => p.transferItems[0]?.transferId === id);
        if (free.length === 0) {
          if (mine.length > 0) return this.view(tx, id); // Ya estaba cargado: escanear dos veces no es un error.
          const other = found[0]?.transferItems[0]?.transfer.code;
          throw conflict(
            other
              ? `Ya va en el traslado ${transferLabel(other)}`
              : 'No está en el almacén de origen de este traslado',
          );
        }
        const loaded = await tx.shipmentTransferItem.count({ where: { transferId: id } });
        if (loaded + free.length > TRANSFER_MAX_PACKAGES) {
          throw conflict(`Un traslado lleva hasta ${TRANSFER_MAX_PACKAGES} bultos`);
        }
        await tx.shipmentTransferItem.createMany({
          data: free.map((p) => ({ tenantId: this.ctx.tenantId(), transferId: id, packageId: p.id })),
        });
        return this.view(tx, id);
      });
    } catch (e) {
      if (isUnique(e)) throw conflict('Otro traslado acaba de cargar ese bulto');
      throw e;
    }
  }

  async unload(id: string, packageId: string): Promise<Transfer> {
    return this.db.transaction(async (tx) => {
      const t = await this.lock(tx, id, ['DRAFT']);
      await this.assertOrigin(tx, t);
      const { count } = await tx.shipmentTransferItem.deleteMany({ where: { transferId: id, packageId } });
      if (count === 0) throw conflict('Ese bulto no está en la carga');
      return this.view(tx, id);
    });
  }

  /** Cierra la carga. En un viaje ocupa la bodega del tramo, entera o nada (ejemplo F). */
  async ready(id: string): Promise<Transfer> {
    return this.db.transaction(async (tx) => {
      const t = await this.lock(tx, id, ['DRAFT']);
      await this.assertOrigin(tx, t);
      await this.warehouses.usableIn(tx, t.destinationWarehouseId);
      const packages = await tx.shipmentPackage.findMany({
        where: { transferItems: { some: { transferId: id } } },
        orderBy: { id: 'asc' },
        select: {
          seq: true,
          weightKg: true,
          lengthCm: true,
          widthCm: true,
          heightCm: true,
          shipment: { select: { code: true } },
        },
      });
      if (packages.length === 0) throw conflict('El traslado no tiene bultos');
      if (t.tripId !== null) await this.occupyHold(tx, t, packages);
      await this.setStatus(tx, id, { status: 'READY' });
      return this.view(tx, id);
    });
  }

  /** Vuelve a borrador y suelta la bodega. */
  async reopen(id: string): Promise<Transfer> {
    return this.db.transaction(async (tx) => {
      const t = await this.lock(tx, id, ['READY']);
      await this.assertOrigin(tx, t);
      await this.inventory.releaseIn(tx, [id], false);
      await this.setStatus(tx, id, { status: 'DRAFT' });
      return this.view(tx, id);
    });
  }

  async cancel(id: string, reason: string): Promise<Transfer> {
    return this.db.transaction(async (tx) => {
      const t = await this.lock(tx, id, ['DRAFT', 'READY']);
      await this.assertOrigin(tx, t);
      const now = this.ctx.now();
      await this.inventory.releaseIn(tx, [id], false);
      await tx.shipmentTransferItem.updateMany({
        where: { transferId: id },
        data: { status: 'CANCELLED', closedAt: now },
      });
      await this.setStatus(tx, id, { status: 'CANCELLED', cancelReason: reason, ...this.closedNow() });
      return this.view(tx, id);
    });
  }

  /** Despacha un traslado sin viaje. Uno con viaje sale al registrar la salida de su parada (F9-Q12). */
  async dispatch(id: string): Promise<Transfer> {
    return this.db.transaction(async (tx) => {
      const t = await this.lock(tx, id, ['READY']);
      await this.assertOrigin(tx, t);
      if (t.tripId !== null) throw conflict('Va en un viaje: sale al registrar la salida de su parada');
      await this.dispatchIn(tx, [id]);
      return this.view(tx, id);
    });
  }

  /** Recibe un bulto (o todos los del envío que vengan en la carga, con su código). Uno que no venía, llega de más. */
  async receive(id: string, input: ReceivePackageRequest): Promise<Transfer> {
    const label = readLabel(input.code);
    return this.db.transaction(async (tx) => {
      const found = await this.packagesOf(tx, label);
      if (found.length === 0) throw new AppError('NOT_FOUND', 'Ese bulto no existe', 404);
      // Lo que falta en otro traslado puede aparecer aquí: se bloquean todos, por id.
      const others = await tx.shipmentTransferItem.findMany({
        where: { packageId: { in: found.map((p) => p.id) }, closedAt: null },
        select: { transferId: true },
      });
      const t = await this.lock(
        tx,
        id,
        ['IN_TRANSIT', 'PARTIALLY_RECEIVED', 'INCIDENT'],
        others.map((o) => o.transferId),
      );
      await this.assertDestination(tx, t);
      const items = await tx.shipmentTransferItem.findMany({
        where: { transferId: id, packageId: { in: found.map((p) => p.id) } },
      });
      // Uno perdido aquí que ya apareció en otro lado no se recibe otra vez.
      const lost = new Set(found.filter((p) => p.status === 'LOST').map((p) => p.id));
      const waiting = items.filter(
        (i) => ['PENDING', 'MISSING'].includes(i.status) || (i.status === 'LOST' && lost.has(i.packageId)),
      );
      if (waiting.length > 0) {
        const ids = waiting.map((i) => i.packageId);
        await this.lockShipments(tx, ids);
        await tx.shipmentTransferItem.updateMany({
          where: { transferId: id, packageId: { in: ids } },
          data: {
            status: input.condition === 'OK' ? 'RECEIVED' : 'DAMAGED',
            damaged: input.condition === 'DAMAGED',
            notes: input.notes,
            receivedAt: this.ctx.now(),
            closedAt: this.ctx.now(),
          },
        });
        await this.store(tx, ids, t.destinationWarehouseId);
        if (input.condition === 'DAMAGED') {
          await this.incident(
            tx,
            t,
            found.filter((p) => ids.includes(p.id)),
            'DAMAGED',
            input.notes,
          );
        }
        await this.settle(tx, id);
        return this.view(tx, id);
      }
      if (items.length > 0) {
        if (items.every((i) => i.status === 'FOUND' || i.status === 'LOST')) {
          throw conflict('Ese bulto apareció en otro traslado');
        }
        if (input.condition === 'OK') return this.view(tx, id); // Ya recibido: escanear dos veces no es un error.
        // 9.6c: lo recibido bien (o de más) se marca dañado mientras se recibe; lo demás ya se cerró.
        const fine = items.filter((i) => (i.status === 'RECEIVED' || i.status === 'EXTRA') && !i.damaged);
        if (label.seq === null) throw conflict('Escanea el bulto dañado, no el envío');
        if (fine.length === 0 || t.status === 'INCIDENT') throw conflict('Ese bulto ya está recibido');
        const ids = fine.map((i) => i.packageId);
        await this.lockShipments(tx, ids);
        for (const i of fine) {
          await tx.shipmentTransferItem.update({
            where: { id: i.id },
            data: { status: i.status === 'EXTRA' ? 'EXTRA' : 'DAMAGED', damaged: true, notes: input.notes },
            select: { id: true },
          });
        }
        await this.incident(
          tx,
          t,
          found.filter((p) => ids.includes(p.id)),
          'DAMAGED',
          input.notes,
        );
        return this.view(tx, id);
      }
      if (t.status === 'INCIDENT') throw conflict('El traslado ya se cerró');
      if (label.seq === null) throw conflict('Ese envío no viene en la carga: escanea el bulto');
      await this.receiveExtra(tx, t, found[0] as PackageRow, input);
      return this.view(tx, id);
    });
  }

  /** Cierra la recepción: lo no escaneado queda faltante, con su incidencia. */
  async close(id: string): Promise<Transfer> {
    return this.db.transaction(async (tx) => {
      const t = await this.lock(tx, id, ['IN_TRANSIT']);
      await this.assertDestination(tx, t);
      const pending = await tx.shipmentTransferItem.findMany({
        where: { transferId: id, status: 'PENDING' },
        select: { packageId: true },
      });
      const ids = pending.map((p) => p.packageId);
      if (ids.length > 0) {
        await this.lockShipments(tx, ids);
        await tx.shipmentTransferItem.updateMany({
          where: { transferId: id, status: 'PENDING' },
          data: { status: 'MISSING' },
        });
        await tx.shipmentPackage.updateMany({ where: { id: { in: ids } }, data: { status: 'MISSING' } });
        await this.incident(tx, t, await this.packagesById(tx, ids), 'MISSING', null);
      }
      await this.setStatus(tx, id, {
        status: ids.length > 0 ? 'PARTIALLY_RECEIVED' : 'RECEIVED',
        ...this.closedNow(),
      });
      return this.view(tx, id);
    });
  }

  /** Confirma la pérdida de un faltante (`transfers.incidents`). El sistema no calcula indemnizaciones (F9-Q13). */
  async confirmLoss(id: string, packageId: string, reason: string): Promise<Transfer> {
    if (!UUID.safeParse(packageId).success) throw NOT_FOUND();
    return this.db.transaction(async (tx) => {
      const t = await this.lock(tx, id, ['PARTIALLY_RECEIVED']);
      await this.assertDestination(tx, t);
      await this.lockShipments(tx, [packageId]);
      const { count } = await tx.shipmentTransferItem.updateMany({
        where: { transferId: id, packageId, status: 'MISSING' },
        data: { status: 'LOST', closedAt: this.ctx.now() },
      });
      if (count === 0) throw conflict('Ese bulto no es un faltante de este traslado');
      await tx.shipmentPackage.updateMany({ where: { id: packageId }, data: { status: 'LOST' } });
      await this.incident(tx, t, await this.packagesById(tx, [packageId]), 'LOST', reason);
      await this.settle(tx, id);
      return this.view(tx, id);
    });
  }

  /** Anota las medidas de un bulto recibido sin ellas (la bodega las necesita). No cambia el precio congelado. */
  async measure(packageId: string, size: MeasurePackageRequest): Promise<void> {
    if (!UUID.safeParse(packageId).success) throw new AppError('NOT_FOUND', 'Ese bulto no existe', 404);
    await this.db.transaction(async (tx) => {
      const [row] = await tx.$queryRaw<{ measured: boolean }[]>`
        SELECT length_cm IS NOT NULL AS measured FROM shipment_packages WHERE id = ${packageId}::uuid FOR UPDATE`;
      if (!row) throw new AppError('NOT_FOUND', 'Ese bulto no existe', 404);
      if (row.measured) throw conflict('Ese bulto ya tiene sus medidas');
      await tx.shipmentPackage.updateMany({ where: { id: packageId }, data: size });
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Con el viaje (boarding), en su transacción y con el viaje ya bloqueado
  // ---------------------------------------------------------------------------------------------------------------

  /** La salida de una parada despacha los traslados listos que suben en ella (F9-Q12). */
  async departIn(tx: Tx, tripId: string, seq: number): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text FROM shipment_transfers
       WHERE trip_id = ${tripId}::uuid AND from_seq = ${seq}::int AND status = 'READY' ORDER BY id FOR UPDATE`;
    await this.dispatchIn(
      tx,
      rows.map((r) => r.id),
    );
  }

  /** Revertir la salida los devuelve a listos; si alguno ya recibió bultos, no se revierte. */
  async revertDepartureIn(tx: Tx, tripId: string, seq: number): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string; code: string; touched: boolean }[]>`
      SELECT t.id::text, t.code,
             (t.status <> 'IN_TRANSIT' OR EXISTS (SELECT 1 FROM shipment_transfer_items i
                WHERE i.transfer_id = t.id AND i.status <> 'PENDING')) AS touched
        FROM shipment_transfers t
       WHERE t.trip_id = ${tripId}::uuid AND t.from_seq = ${seq}::int
         AND t.status IN ('IN_TRANSIT', 'RECEIVED', 'PARTIALLY_RECEIVED', 'INCIDENT')
       ORDER BY t.id FOR UPDATE OF t`;
    const touched = rows.find((r) => r.touched);
    if (touched) {
      throw conflict(
        `El traslado ${transferLabel(touched.code)} ya se está recibiendo: la salida no se revierte`,
      );
    }
    const ids = rows.map((r) => r.id);
    if (ids.length === 0) return;
    const items = await tx.shipmentTransferItem.findMany({
      where: { transferId: { in: ids } },
      select: { packageId: true },
    });
    await this.lockShipments(
      tx,
      items.map((i) => i.packageId),
    );
    await tx.$executeRaw`
      UPDATE shipment_packages p SET status = 'STORED', current_warehouse_id = t.origin_warehouse_id
        FROM shipment_transfer_items i JOIN shipment_transfers t ON t.id = i.transfer_id
       WHERE i.package_id = p.id AND i.transfer_id = ANY(${ids}::uuid[])`;
    await tx.shipmentTransfer.updateMany({
      where: { id: { in: ids } },
      data: { status: 'READY', dispatchedAt: null, dispatchedByKind: null, dispatchedById: null },
    });
  }

  // ---------------------------------------------------------------------------------------------------------------

  private async dispatchIn(tx: Tx, ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const items = await tx.shipmentTransferItem.findMany({
      where: { transferId: { in: ids } },
      select: { packageId: true },
    });
    const packageIds = items.map((i) => i.packageId);
    await this.lockShipments(tx, packageIds);
    await tx.shipmentPackage.updateMany({
      where: { id: { in: packageIds } },
      data: { status: 'IN_TRANSIT', currentWarehouseId: null },
    });
    const actor = this.ctx.actor();
    await tx.shipmentTransfer.updateMany({
      where: { id: { in: ids } },
      data: {
        status: 'IN_TRANSIT',
        dispatchedAt: this.ctx.now(),
        dispatchedByKind: actor.kind,
        dispatchedById: actor.id,
      },
    });
  }

  /** Almacenes y viaje de un traslado nuevo o en borrador. */
  private async planned(tx: Tx, input: TransferRequest) {
    const origin = await this.warehouses.usableIn(tx, input.originWarehouseId);
    await this.warehouses.usableIn(tx, input.destinationWarehouseId);
    await this.warehouses.assertOperates(tx, origin);
    if (input.trip) {
      const { tripId, fromSeq, toSeq, zoneCode } = input.trip;
      const trip = await tx.trip.findFirst({
        where: { id: tripId },
        select: {
          status: true,
          version: { select: { zones: { where: { kind: 'HOLD' }, select: { code: true } } } },
          stops: { select: { seq: true, actualDepartureAt: true, location: { select: { name: true } } } },
        },
      });
      if (!trip) throw invalid('El viaje no es de la empresa');
      if (trip.status !== 'OPEN_FOR_SALE' && trip.status !== 'DEPARTED') {
        throw conflict('El viaje no está a la venta');
      }
      const from = trip.stops.find((s) => s.seq === fromSeq);
      if (!from || !trip.stops.some((s) => s.seq === toSeq)) throw invalid('Ese tramo no es del viaje');
      if (from.actualDepartureAt) throw conflict(`El viaje ya salió de ${from.location.name}`);
      if (!trip.version?.zones.some((z) => z.code === zoneCode)) {
        throw invalid(`El viaje no tiene una bodega ${zoneCode}`);
      }
    }
    return {
      originWarehouseId: input.originWarehouseId,
      destinationWarehouseId: input.destinationWarehouseId,
      tripId: input.trip?.tripId ?? null,
      fromSeq: input.trip?.fromSeq ?? null,
      toSeq: input.trip?.toSeq ?? null,
      zoneCode: input.trip?.zoneCode ?? null,
      carrier: input.carrier,
      observations: input.observations,
    };
  }

  /** El traslado (y otros, si se dan), bloqueado después de su viaje, en uno de esos estados. */
  private async lock(
    tx: Tx,
    id: string,
    statuses: TransferStatus[],
    alsoIds: string[] = [],
  ): Promise<Locked> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    const before = await tx.shipmentTransfer.findFirst({ where: { id }, select: { tripId: true } });
    if (!before) throw NOT_FOUND();
    // El viaje antes que el traslado, como la salida: compartido, para que no salga mientras tanto.
    if (before.tripId) await tx.$queryRaw`SELECT 1 FROM trips WHERE id = ${before.tripId}::uuid FOR SHARE`;
    const ids = [...new Set([id, ...alsoIds])].sort();
    await tx.$queryRaw`SELECT 1 FROM shipment_transfers WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
    const t = await tx.shipmentTransfer.findFirstOrThrow({
      where: { id },
      select: {
        id: true,
        code: true,
        status: true,
        originWarehouseId: true,
        destinationWarehouseId: true,
        tripId: true,
        fromSeq: true,
        toSeq: true,
        zoneCode: true,
      },
    });
    if (t.tripId !== before.tripId) throw conflict('Otra persona cambió el traslado: vuelve a abrirlo');
    if (!statuses.includes(t.status)) throw conflict(STATE_MESSAGE[t.status]);
    return t;
  }

  private async assertOrigin(tx: Tx, t: Locked): Promise<void> {
    await this.warehouses.assertOperates(tx, await this.warehouses.usableIn(tx, t.originWarehouseId));
  }

  private async assertDestination(tx: Tx, t: Locked): Promise<void> {
    const w = await tx.warehouse.findFirstOrThrow({
      where: { id: t.destinationWarehouseId },
      select: { name: true, branchId: true },
    });
    await this.warehouses.assertOperates(tx, w);
  }

  private async occupyHold(
    tx: Tx,
    t: Locked,
    packages: {
      seq: number;
      weightKg: Prisma.Decimal;
      lengthCm: number | null;
      widthCm: number | null;
      heightCm: number | null;
      shipment: { code: string };
    }[],
  ): Promise<void> {
    const { tripId, fromSeq, toSeq, zoneCode } = t;
    if (tripId === null || fromSeq === null || toSeq === null)
      throw new Error('El traslado no va en un viaje');
    const stop = await tx.tripStop.findFirst({
      where: { tripId, seq: fromSeq },
      select: { actualDepartureAt: true, location: { select: { name: true } } },
    });
    if (stop?.actualDepartureAt) throw conflict(`El viaje ya salió de ${stop.location.name}`);
    const pools = await tx.tripCapacityPool.findMany({
      where: {
        tripId,
        scope: 'ZONE',
        zoneCode,
        dimension: { in: ['WEIGHT_KG', 'VOLUME_M3', 'UNITS'] },
      },
      select: { id: true, dimension: true },
    });
    if (pools.length === 0) throw conflict(`La bodega ${zoneCode} no tiene capacidad configurada`);
    const quantity = {
      WEIGHT_KG: () => packages.reduce((s, p) => s.plus(p.weightKg), new Prisma.Decimal(0)).toNumber(),
      VOLUME_M3: () => {
        const without = packages.find((p) => p.lengthCm === null);
        if (without) {
          throw conflict(
            `Faltan las medidas de ${packageLabel(without.shipment.code, without.seq)}: la bodega ${zoneCode} cuenta el volumen`,
          );
        }
        // Sube al milésimo de m³: nunca ocupa menos de lo real.
        return Math.ceil(packages.reduce((s, p) => s + cm3(p), 0) / 1000) / 1000;
      },
      UNITS: () => packages.length,
    };
    await this.inventory.allocateIn(tx, {
      tripId,
      fromSeq,
      toSeq,
      holderType: 'TRANSFER',
      holderId: t.id,
      pools: pools.map((p) => ({
        poolId: p.id,
        quantity: quantity[p.dimension as keyof typeof quantity](),
      })),
    });
  }

  private async receiveExtra(tx: Tx, t: Locked, p: PackageRow, input: ReceivePackageRequest): Promise<void> {
    await this.lockShipments(tx, [p.id]);
    const open = await tx.shipmentTransferItem.findFirst({
      where: { packageId: p.id, closedAt: null },
      select: { id: true, status: true, transferId: true, transfer: { select: { code: true } } },
    });
    if (open && open.status !== 'MISSING') {
      throw conflict(`Ese bulto va en el traslado ${transferLabel(open.transfer.code)}: recíbelo ahí`);
    }
    const now = this.ctx.now();
    if (open) {
      await tx.shipmentTransferItem.update({
        where: { id: open.id },
        data: { status: 'FOUND', closedAt: now },
        select: { id: true },
      });
    }
    const damaged = input.condition === 'DAMAGED';
    await tx.shipmentTransferItem.create({
      data: {
        tenantId: this.ctx.tenantId(),
        transferId: t.id,
        packageId: p.id,
        status: 'EXTRA',
        damaged,
        notes: input.notes,
        receivedAt: now,
        closedAt: now,
      },
      select: { id: true },
    });
    await this.store(tx, [p.id], t.destinationWarehouseId);
    await this.incident(tx, t, [p], 'EXTRA', input.notes);
    if (damaged) await this.incident(tx, t, [p], 'DAMAGED', input.notes);
    if (open) await this.settle(tx, open.transferId);
  }

  /** Un traslado cerrado en parte: sin faltantes queda recibido o, con pérdidas, como incidencia. */
  private async settle(tx: Tx, id: string): Promise<void> {
    const t = await tx.shipmentTransfer.findFirstOrThrow({ where: { id }, select: { status: true } });
    if (t.status !== 'PARTIALLY_RECEIVED' && t.status !== 'INCIDENT') return;
    const items = await tx.shipmentTransferItem.findMany({
      where: { transferId: id, status: { in: ['MISSING', 'LOST'] } },
      select: { status: true },
    });
    if (items.some((i) => i.status === 'MISSING')) return;
    const status = items.length > 0 ? 'INCIDENT' : 'RECEIVED';
    if (status !== t.status) await this.setStatus(tx, id, { status });
  }

  private async store(tx: Tx, packageIds: string[], warehouseId: string): Promise<void> {
    await tx.shipmentPackage.updateMany({
      where: { id: { in: packageIds } },
      data: { status: 'STORED', currentWarehouseId: warehouseId },
    });
  }

  /** Los envíos de esos bultos, en orden: los traslados que comparten envíos no se interbloquean. */
  private async lockShipments(tx: Tx, packageIds: string[]): Promise<void> {
    await tx.$queryRaw`
      SELECT 1 FROM shipments WHERE id IN (
        SELECT shipment_id FROM shipment_packages WHERE id = ANY(${packageIds}::uuid[])) ORDER BY id FOR UPDATE`;
  }

  private async incident(
    tx: Tx,
    t: Locked,
    packages: PackageRow[],
    kind: IncidentKind,
    notes: string | null,
  ): Promise<void> {
    const actor = this.ctx.actor();
    await tx.shipmentIncident.createMany({
      data: packages.map((p) => ({
        tenantId: this.ctx.tenantId(),
        shipmentId: p.shipmentId,
        packageId: p.id,
        transferId: t.id,
        kind,
        notes,
        reportedByKind: actor.kind,
        reportedById: actor.id,
        occurredAt: this.ctx.now(),
      })),
    });
  }

  private async packagesOf(tx: Tx, label: { code: string; seq: number | null }): Promise<PackageRow[]> {
    return this.packages(tx, {
      shipment: { code: label.code },
      ...(label.seq === null ? {} : { seq: label.seq }),
    });
  }
  private packagesById(tx: Tx, ids: string[]): Promise<PackageRow[]> {
    return this.packages(tx, { id: { in: ids } });
  }
  private async packages(tx: Tx, where: Prisma.ShipmentPackageWhereInput): Promise<PackageRow[]> {
    const rows = await tx.shipmentPackage.findMany({
      where,
      orderBy: { id: 'asc' },
      select: { id: true, shipmentId: true, seq: true, status: true, shipment: { select: { code: true } } },
    });
    return rows.map(({ shipment, ...p }) => ({ ...p, code: shipment.code }));
  }

  private closedNow() {
    const actor = this.ctx.actor();
    return { closedAt: this.ctx.now(), closedByKind: actor.kind, closedById: actor.id };
  }

  private async setStatus(
    tx: Tx,
    id: string,
    data: Prisma.ShipmentTransferUncheckedUpdateInput,
  ): Promise<void> {
    await tx.shipmentTransfer.update({ where: { id }, data, select: { id: true } });
  }

  private async view(tx: Tx, id: string): Promise<Transfer> {
    const row = await tx.shipmentTransfer.findFirst({ where: { id }, include: FULL });
    if (!row) throw NOT_FOUND();
    // El daño (o lo que llegó de más) de cada bulto en este traslado, con sus fotos (9.6c).
    const incidents = await tx.shipmentIncident.findMany({
      where: { transferId: id, kind: { in: ['DAMAGED', 'EXTRA'] } },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        kind: true,
        packageId: true,
        evidence: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { id: true } },
      },
    });
    const byPackage = new Map<string, { id: string; photos: string[] }>();
    for (const i of incidents) {
      if (i.kind === 'EXTRA' && byPackage.has(i.packageId)) continue;
      byPackage.set(i.packageId, { id: i.id, photos: i.evidence.map((e) => e.id) });
    }
    return { ...toTransfer(row, byPackage), hold: await this.hold(tx, row) };
  }

  /** La bodega en el tramo del traslado: lo libre en el tramo más lleno y lo que ocupa él (9.6c). */
  private async hold(tx: Tx, t: FullRow): Promise<TransferHold | null> {
    const { tripId, fromSeq, toSeq, zoneCode } = t;
    if (tripId === null || fromSeq === null || toSeq === null || zoneCode === null) return null;
    const trip = await tx.trip.findFirst({
      where: { id: tripId },
      select: {
        version: { select: { zones: { where: { kind: 'HOLD', code: zoneCode }, select: { name: true } } } },
      },
    });
    const zone = trip?.version?.zones[0];
    const now = this.ctx.now();
    const pools = await tx.$queryRaw<{ dimension: string; capacity: string; used: string; mine: string }[]>`
      SELECT p.dimension::text AS dimension, p.capacity::text,
             (SELECT coalesce(max(x.u), 0) FROM (
                SELECT coalesce(sum(a.quantity), 0) AS u
                  FROM generate_series(${fromSeq}::int, ${toSeq}::int - 1) AS s(seq)
                  LEFT JOIN pool_allocations a
                         ON a.pool_id = p.id AND a.stop_range @> s.seq AND a.status <> 'RELEASED'
                        AND NOT (a.status = 'HELD' AND a.hold_expires_at < ${now})
                 GROUP BY s.seq) x)::text AS used,
             (SELECT coalesce(sum(a.quantity), 0) FROM pool_allocations a
               WHERE a.pool_id = p.id AND a.holder_id = ${t.id}::uuid AND a.status <> 'RELEASED')::text AS mine
        FROM trip_capacity_pools p
       WHERE p.trip_id = ${tripId}::uuid AND p.scope = 'ZONE' AND p.zone_code = ${zoneCode}
         AND p.dimension::text = ANY(${HOLD_DIMENSIONS}::text[])
       ORDER BY p.dimension`;
    return {
      name: zone?.name ?? zoneCode,
      pools: pools.map((p) => ({
        dimension: p.dimension,
        capacity: Number(p.capacity),
        free: Number(p.capacity) - Number(p.used),
        mine: Number(p.mine),
      })),
    };
  }
}

const STATE_MESSAGE: Record<TransferStatus, string> = {
  DRAFT: 'El traslado está en borrador',
  READY: 'El traslado está listo: ábrelo para cambiarlo',
  IN_TRANSIT: 'El traslado está en camino',
  RECEIVED: 'El traslado ya está recibido',
  PARTIALLY_RECEIVED: 'El traslado se recibió en parte',
  INCIDENT: 'El traslado se cerró con pérdidas',
  CANCELLED: 'El traslado está anulado',
};

function readLabel(raw: string): { code: string; seq: number | null } {
  const label = parsePackageLabel(raw);
  if (!label) throw invalid('Ese código no es de una encomienda: vuelve a escanearlo');
  return label;
}

const isUnique = (e: unknown): boolean =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
const cm3 = (p: { lengthCm: number | null; widthCm: number | null; heightCm: number | null }) =>
  (p.lengthCm ?? 0) * (p.widthCm ?? 0) * (p.heightCm ?? 0);

function toSummary(t: SummaryRow): TransferSummary {
  const stop = (seq: number | null) => t.trip?.stops.find((s) => s.seq === seq)?.location.name ?? '';
  return {
    id: t.id,
    code: t.code,
    label: transferLabel(t.code),
    status: t.status,
    origin: toWarehouseRef(t.origin),
    destination: toWarehouseRef(t.destination),
    trip:
      t.trip && t.fromSeq !== null && t.toSeq !== null && t.zoneCode !== null
        ? {
            id: t.trip.id,
            code: t.trip.code,
            fromSeq: t.fromSeq,
            toSeq: t.toSeq,
            fromName: stop(t.fromSeq),
            toName: stop(t.toSeq),
            zoneCode: t.zoneCode,
            vehicleCode: t.trip.vehicle?.code ?? null,
            departureAt:
              t.trip.stops.find((s) => s.seq === t.fromSeq)?.plannedDepartureAt?.toISOString() ?? null,
          }
        : null,
    carrier: t.carrier,
    packages: t._count.items,
    createdAt: t.createdAt.toISOString(),
    dispatchedAt: t.dispatchedAt?.toISOString() ?? null,
    closedAt: t.closedAt?.toISOString() ?? null,
  };
}

function toTransfer(
  t: FullRow,
  incidents: Map<string, { id: string; photos: string[] }>,
): Omit<Transfer, 'hold'> {
  const load = t.items.filter((i) => i.status !== 'EXTRA').map((i) => i.package);
  return {
    ...toSummary(t),
    observations: t.observations,
    cancelReason: t.cancelReason,
    items: t.items.map((i) => ({
      packageId: i.packageId,
      label: packageLabel(i.package.shipment.code, i.package.seq),
      shipmentId: i.package.shipment.id,
      destination: toBranch(i.package.shipment.destination),
      weightKg: i.package.weightKg.toFixed(3),
      measured: i.package.lengthCm !== null,
      status: i.status,
      damaged: i.damaged,
      notes: i.notes,
      receivedAt: i.receivedAt?.toISOString() ?? null,
      incident: incidents.get(i.packageId) ?? null,
    })),
    weightKg: load.reduce((s, p) => s.plus(p.weightKg), new Prisma.Decimal(0)).toFixed(3),
    volumeM3: load.some((p) => p.lengthCm === null)
      ? null
      : (load.reduce((s, p) => s + cm3(p), 0) / 1_000_000).toFixed(6),
  };
}
