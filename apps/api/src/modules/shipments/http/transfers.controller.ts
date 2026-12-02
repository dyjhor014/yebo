import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CreateWarehouseRequestSchema,
  LoadPackagesRequestSchema,
  MeasurePackageRequestSchema,
  PackageRefRequestSchema,
  ReceivePackageRequestSchema,
  TransferReasonRequestSchema,
  TransferRequestSchema,
  TransferTripsQuerySchema,
  TransfersQuerySchema,
  UpdateWarehouseRequestSchema,
  type ReceivePackageRequest,
  type StoredPackagesResponse,
  type Transfer,
  type TransferDeskTripsResponse,
  type TransferRequest,
  type TransfersResponse,
  type Warehouse,
  type WarehousePlacesResponse,
  type WarehousesResponse,
} from '@yebo/contracts';
import { createZodDto } from 'nestjs-zod';
import { AppError } from '../../../common/errors/app-error';
import { Protected, RequiresModule } from '../../access/route-policy';
import { TransfersService } from '../transfers.service';
import { WarehousesService } from '../warehouses.service';

class CreateWarehouseRequestDto extends createZodDto(CreateWarehouseRequestSchema) {}
class UpdateWarehouseRequestDto extends createZodDto(UpdateWarehouseRequestSchema) {}
class TransferRequestDto extends createZodDto(TransferRequestSchema) {}
class LoadPackagesRequestDto extends createZodDto(LoadPackagesRequestSchema) {}
class PackageRefRequestDto extends createZodDto(PackageRefRequestSchema) {}
class TransferReasonRequestDto extends createZodDto(TransferReasonRequestSchema) {}
class ReceivePackageRequestDto extends createZodDto(ReceivePackageRequestSchema) {}
class MeasurePackageRequestDto extends createZodDto(MeasurePackageRequestSchema) {}

/**
 * Almacenes y traslados (Fase 9.3; módulo PARCELS). Trasladar y recibir lo ya aceptado es FULFILL: también con la empresa
 * suspendida (multitenancy §5). Consultar, READ con `shipments.read`; los almacenes, CONFIGURE.
 */
@ApiTags('transfers')
@RequiresModule('PARCELS')
@Controller({ version: '1' })
export class TransfersController {
  constructor(
    private readonly transfers: TransfersService,
    private readonly warehouses: WarehousesService,
  ) {}

  @Get('warehouses')
  @Protected('shipments.read', 'READ')
  async listWarehouses(): Promise<WarehousesResponse> {
    return { warehouses: await this.warehouses.list() };
  }

  @Get('warehouse-places')
  @Protected('warehouses.manage', 'READ')
  places(): Promise<WarehousePlacesResponse> {
    return this.warehouses.places();
  }

  @Post('warehouses')
  @Protected('warehouses.manage', 'CONFIGURE')
  createWarehouse(@Body() body: CreateWarehouseRequestDto): Promise<Warehouse> {
    return this.warehouses.create(body);
  }

  @Put('warehouses/:id')
  @Protected('warehouses.manage', 'CONFIGURE')
  renameWarehouse(@Param('id') id: string, @Body() body: UpdateWarehouseRequestDto): Promise<Warehouse> {
    return this.warehouses.rename(id, body.name);
  }

  @Post('warehouses/:id/archive')
  @HttpCode(200)
  @Protected('warehouses.manage', 'CONFIGURE')
  archiveWarehouse(@Param('id') id: string): Promise<Warehouse> {
    return this.warehouses.archive(id, true);
  }

  @Post('warehouses/:id/restore')
  @HttpCode(200)
  @Protected('warehouses.manage', 'CONFIGURE')
  restoreWarehouse(@Param('id') id: string): Promise<Warehouse> {
    return this.warehouses.archive(id, false);
  }

  @Get('warehouses/:id/packages')
  @Protected('shipments.read', 'READ')
  async stored(@Param('id') id: string): Promise<StoredPackagesResponse> {
    return { packages: await this.warehouses.stored(id) };
  }

  @Post('shipment-packages/:id/measure')
  @HttpCode(204)
  @Protected('transfers.manage', 'FULFILL')
  measure(@Param('id') id: string, @Body() body: MeasurePackageRequestDto): Promise<void> {
    return this.transfers.measure(id, body);
  }

  @Get('transfer-desk/trips')
  @Protected('shipments.read', 'READ')
  async trips(@Query() query: Record<string, unknown>): Promise<TransferDeskTripsResponse> {
    const parsed = TransferTripsQuerySchema.safeParse(query);
    if (!parsed.success) throw new AppError('VALIDATION_FAILED', 'Fecha no válida', 400);
    return { trips: await this.transfers.deskTrips(parsed.data.date) };
  }

  @Get('transfers')
  @Protected('shipments.read', 'READ')
  async list(@Query() query: Record<string, unknown>): Promise<TransfersResponse> {
    const parsed = TransfersQuerySchema.safeParse(query);
    if (!parsed.success) throw new AppError('VALIDATION_FAILED', 'Búsqueda no válida', 400);
    return { transfers: await this.transfers.list(parsed.data) };
  }

  @Get('transfers/:id')
  @Protected('shipments.read', 'READ')
  get(@Param('id') id: string): Promise<Transfer> {
    return this.transfers.get(id);
  }

  @Post('transfers')
  @Protected('transfers.manage', 'FULFILL')
  create(@Body() body: TransferRequestDto): Promise<Transfer> {
    return this.transfers.create(body as TransferRequest);
  }

  @Put('transfers/:id')
  @Protected('transfers.manage', 'FULFILL')
  update(@Param('id') id: string, @Body() body: TransferRequestDto): Promise<Transfer> {
    return this.transfers.update(id, body as TransferRequest);
  }

  @Post('transfers/:id/packages')
  @HttpCode(200)
  @Protected('transfers.manage', 'FULFILL')
  load(@Param('id') id: string, @Body() body: LoadPackagesRequestDto): Promise<Transfer> {
    return this.transfers.load(id, body.code);
  }

  @Post('transfers/:id/packages/remove')
  @HttpCode(200)
  @Protected('transfers.manage', 'FULFILL')
  unload(@Param('id') id: string, @Body() body: PackageRefRequestDto): Promise<Transfer> {
    return this.transfers.unload(id, body.packageId);
  }

  @Post('transfers/:id/ready')
  @HttpCode(200)
  @Protected('transfers.manage', 'FULFILL')
  ready(@Param('id') id: string): Promise<Transfer> {
    return this.transfers.ready(id);
  }

  @Post('transfers/:id/reopen')
  @HttpCode(200)
  @Protected('transfers.manage', 'FULFILL')
  reopen(@Param('id') id: string): Promise<Transfer> {
    return this.transfers.reopen(id);
  }

  @Post('transfers/:id/cancel')
  @HttpCode(200)
  @Protected('transfers.manage', 'FULFILL')
  cancel(@Param('id') id: string, @Body() body: TransferReasonRequestDto): Promise<Transfer> {
    return this.transfers.cancel(id, body.reason);
  }

  @Post('transfers/:id/dispatch')
  @HttpCode(200)
  @Protected('transfers.manage', 'FULFILL')
  dispatch(@Param('id') id: string): Promise<Transfer> {
    return this.transfers.dispatch(id);
  }

  @Post('transfers/:id/receive')
  @HttpCode(200)
  @Protected('transfers.receive', 'FULFILL')
  receive(@Param('id') id: string, @Body() body: ReceivePackageRequestDto): Promise<Transfer> {
    return this.transfers.receive(id, body as ReceivePackageRequest);
  }

  @Post('transfers/:id/close')
  @HttpCode(200)
  @Protected('transfers.receive', 'FULFILL')
  close(@Param('id') id: string): Promise<Transfer> {
    return this.transfers.close(id);
  }

  @Post('transfers/:id/packages/:packageId/lost')
  @HttpCode(200)
  @Protected('transfers.incidents', 'FULFILL')
  confirmLoss(
    @Param('id') id: string,
    @Param('packageId') packageId: string,
    @Body() body: TransferReasonRequestDto,
  ): Promise<Transfer> {
    return this.transfers.confirmLoss(id, packageId, body.reason);
  }
}
