import { Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { AppError } from '../../common/errors/app-error';
import type { RequestContextStore } from '../../infrastructure/context/request-context';
import type { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { EffectiveModulesService } from '../access/effective-modules.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
const invalid = (message: string) => new AppError('VALIDATION_FAILED', message, 400);
const conflict = (message: string) => new AppError('CONFLICT', message, 409);

/** Por qué canales puede vender la persona (F8-Q2, F6-Q4): lo usan los pasajes (8.2) y las encomiendas (9.2). */
@Injectable()
export class SalesChannelAccess {
  constructor(
    private readonly cls: ClsService<RequestContextStore>,
    private readonly modules: EffectiveModulesService,
  ) {}

  /**
   * El canal de la venta (F8-Q2): activo; un mostrador, solo si la persona trabaja en su sucursal (F6-Q4); una agencia,
   * con el módulo AGENCIES y la agencia sin archivar.
   */
  async load(tx: Tx, channelId: string) {
    const channel = await tx.salesChannel.findFirst({
      where: { id: channelId },
      select: {
        id: true,
        kind: true,
        isActive: true,
        branchId: true,
        agency: { select: { archivedAt: true } },
      },
    });
    if (!channel) throw invalid('Ese canal de venta no es de la empresa');
    if (!channel.isActive) throw conflict('Ese canal de venta está inactivo');
    if (channel.kind === 'EXTERNAL_AGENCY') {
      if (!(await this.modules.current()).has('AGENCIES')) {
        throw new AppError('MODULE_NOT_ENABLED', 'La empresa no tiene habilitado el módulo de agencias', 403);
      }
      if (!channel.agency || channel.agency.archivedAt)
        throw conflict('La agencia de ese canal está archivada');
    }
    const principal = this.cls.get('principal');
    if (channel.kind === 'COUNTER' && channel.branchId && principal) {
      const scopes = await tx.membershipBranchScope.findMany({
        where: { membershipId: principal.membershipId },
        select: { branchId: true },
      });
      if (scopes.length > 0 && !scopes.some((s) => s.branchId === channel.branchId)) {
        throw new AppError('FORBIDDEN', 'No vendes en la sucursal de ese mostrador', 403);
      }
    }
    return channel;
  }
}
