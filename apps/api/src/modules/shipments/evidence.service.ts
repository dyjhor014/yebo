import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  EVIDENCE_PER_TARGET,
  EvidenceKindSchema,
  type AccessPurpose,
  type EvidenceKind,
  type EvidenceTarget,
} from '@yebo/contracts';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { jpegPhoto } from '../../common/images/jpeg-photo';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { ObjectStorage } from '../../infrastructure/storage/object-storage';
import { PermissionService } from '../access/permission.service';
import { FleetContext } from '../fleet/fleet-context';
import { WarehousesService } from './warehouses.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Evidencia no encontrada', 404);
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);

/**
 * Fotos de una entrega o devolución, de una incidencia (F9-Q13) o de un pedido de entrega excepcional (Fase 9.4b; P57).
 * Privadas, recodificadas a JPEG sin metadatos; solo se agregan. Ver el documento o la firma exige `customers.pii.read` y
 * queda en el registro de accesos.
 */
@Injectable()
export class ShipmentEvidenceService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
    private readonly storage: ObjectStorage,
    private readonly permissions: PermissionService,
    private readonly warehouses: WarehousesService,
  ) {}

  /** Devuelve el id del envío. */
  async add(target: EvidenceTarget, targetId: string, kind: unknown, body: unknown): Promise<string> {
    if (!this.storage.enabled) {
      throw new AppError('SERVICE_UNAVAILABLE', 'El almacenamiento de archivos no está configurado', 503);
    }
    if (!UUID.safeParse(targetId).success) throw NOT_FOUND();
    const parsed = EvidenceKindSchema.safeParse(target === 'INCIDENT' ? (kind ?? 'PHOTO') : kind);
    if (!parsed.success)
      throw invalid('La evidencia es el documento (DOCUMENT), una foto (PHOTO) o la firma (SIGNATURE)');
    if (target === 'INCIDENT' && parsed.data !== 'PHOTO') throw invalid('Una incidencia lleva fotos');
    // Revisa antes de procesar la foto.
    const shipmentId = await this.db.transaction((tx) => this.slot(tx, target, targetId));
    const photo = await jpegPhoto(body);
    const tenantId = this.ctx.tenantId();
    const actor = this.ctx.actor();
    const fileId = randomUUID();
    const storageKey = `tenants/${tenantId}/shipments/${shipmentId}/${fileId}.jpg`;
    await this.storage.put(storageKey, photo.data, 'image/jpeg');
    try {
      await this.db.transaction(async (tx) => {
        await this.slot(tx, target, targetId);
        await tx.fileAsset.create({
          data: {
            id: fileId,
            tenantId,
            kind: 'SHIPMENT_EVIDENCE',
            visibility: 'PRIVATE',
            status: 'READY',
            storageKey,
            mime: 'image/jpeg',
            sizeBytes: photo.data.length,
            width: photo.width,
            height: photo.height,
            checksumSha256: createHash('sha256').update(photo.data).digest(),
            uploadedByKind: actor.kind,
            uploadedById: actor.id,
          },
        });
        await tx.shipmentEvidence.create({
          data: {
            tenantId,
            shipmentId,
            kind: parsed.data,
            ...column(target, targetId),
            fileAssetId: fileId,
            createdByKind: actor.kind,
            createdById: actor.id,
            createdAt: this.ctx.now(),
          },
          select: { id: true },
        });
      });
    } catch (error) {
      await this.storage.delete(storageKey).catch(() => undefined);
      throw error;
    }
    return shipmentId;
  }

  /** La foto, con sesión y permiso; nunca pública. */
  async file(shipmentId: string, evidenceId: string, purpose: AccessPurpose | null) {
    if (!UUID.safeParse(shipmentId).success || !UUID.safeParse(evidenceId).success) throw NOT_FOUND();
    const canSeePersonal = (await this.permissions.current()).has('customers.pii.read');
    const actor = this.ctx.actor();
    const key = await this.db.transaction(async (tx) => {
      const row = await tx.shipmentEvidence.findFirst({
        where: { id: evidenceId, shipmentId },
        select: {
          kind: true,
          file: { select: { storageKey: true, status: true } },
          delivery: { select: { method: true } },
        },
      });
      if (!row || row.file.status !== 'READY') throw NOT_FOUND();
      if (row.kind !== 'PHOTO') {
        if (!canSeePersonal) {
          throw new AppError('FORBIDDEN', 'No tienes permiso para ver documentos ni firmas', 403);
        }
        if (!purpose) throw invalid('Indica para qué se ve');
        const party = await tx.shipmentParty.findFirstOrThrow({
          where: { shipmentId, role: row.delivery?.method === 'RETURN' ? 'SENDER' : 'RECIPIENT' },
          select: { id: true, tenantId: true },
        });
        await tx.personalDataAccessLog.createMany({
          data: [
            {
              tenantId: party.tenantId,
              shipmentPartyId: party.id,
              field: 'EVIDENCE',
              purpose,
              actorKind: actor.kind,
              actorId: actor.id,
            },
          ],
        });
      }
      return row.file.storageKey;
    });
    const object = await this.storage.get(key);
    if (!object) throw NOT_FOUND();
    return { body: object.body, filename: `encomienda-${evidenceId}.jpg` };
  }

  /** Tipos de evidencia que ya tiene un pedido excepcional. */
  async kindsOf(tx: Tx, authorizationId: string): Promise<Set<EvidenceKind>> {
    const rows = await tx.shipmentEvidence.findMany({
      where: { authorizationId },
      select: { kind: true },
    });
    return new Set(rows.map((r) => r.kind));
  }

  /** El envío del destino, con su cupo y el ámbito de la persona. Bloquea el envío: el cupo no se pasa en paralelo. */
  private async slot(tx: Tx, target: EvidenceTarget, targetId: string): Promise<string> {
    const found = await this.target(tx, target, targetId);
    if (!found) throw NOT_FOUND();
    await tx.$queryRaw`SELECT 1 FROM shipments WHERE id = ${found.shipmentId}::uuid FOR UPDATE`;
    if (target === 'AUTHORIZATION') {
      const a = await tx.shipmentAuthorization.findUniqueOrThrow({ where: { id: targetId } });
      if (a.kind !== 'EXCEPTIONAL_DELIVERY') throw NOT_FOUND();
      if (a.consumedAt) throw conflict('Ese pedido ya se usó');
    }
    await this.warehouses.assertOperates(tx, found.place);
    if ((await tx.shipmentEvidence.count({ where: column(target, targetId) })) >= EVIDENCE_PER_TARGET) {
      throw conflict(`Hasta ${EVIDENCE_PER_TARGET} archivos de evidencia`);
    }
    return found.shipmentId;
  }

  private async target(
    tx: Tx,
    target: EvidenceTarget,
    id: string,
  ): Promise<{ shipmentId: string; place: { name: string; branchId: string | null } } | null> {
    if (target === 'DELIVERY') {
      const d = await tx.deliveryConfirmation.findUnique({
        where: { id },
        select: { shipmentId: true, branchId: true, branch: { select: { name: true } } },
      });
      return d && { shipmentId: d.shipmentId, place: { name: d.branch.name, branchId: d.branchId } };
    }
    if (target === 'INCIDENT') {
      const i = await tx.shipmentIncident.findUnique({
        where: { id },
        select: {
          shipmentId: true,
          transfer: { select: { destination: { select: { name: true, branchId: true } } } },
        },
      });
      return i && { shipmentId: i.shipmentId, place: i.transfer.destination };
    }
    const a = await tx.shipmentAuthorization.findUnique({
      where: { id },
      select: {
        shipmentId: true,
        shipment: { select: { destinationBranchId: true, destination: { select: { name: true } } } },
      },
    });
    return (
      a && {
        shipmentId: a.shipmentId,
        place: { name: a.shipment.destination.name, branchId: a.shipment.destinationBranchId },
      }
    );
  }
}

function column(target: EvidenceTarget, id: string) {
  if (target === 'DELIVERY') return { deliveryId: id };
  if (target === 'INCIDENT') return { incidentId: id };
  return { authorizationId: id };
}
