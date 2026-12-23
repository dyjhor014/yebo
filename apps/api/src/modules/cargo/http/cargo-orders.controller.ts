import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  AcceptCargoQuoteRequestSchema,
  AssignCargoRequestSchema,
  CargoLoadingRequestSchema,
  CargoOrdersQuerySchema,
  CargoQuoteRequestSchema,
  CargoSettingsSchema,
  ContractCargoOrderRequestSchema,
  CreateCargoOrderRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKeySchema,
  IssueCargoQuoteRequestSchema,
  QuickCargoSaleRequestSchema,
  ReasonRequestSchema,
  type AcceptCargoQuoteRequest,
  type AssignCargoRequest,
  type CargoOrder,
  type CargoOrdersResponse,
  type CargoTracking,
  type TripCargo,
  type CargoPricing,
  type CargoSettings,
  type ContractCargoOrderRequest,
  type CreateCargoOrderRequest,
  type IssueCargoQuoteRequest,
  type QuickCargoSaleRequest,
} from '@yebo/contracts';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { AppError } from '../../../common/errors/app-error';
import { Protected, RequiresModule } from '../../access/route-policy';
import { CargoAssignmentsService } from '../cargo-assignments.service';
import { CargoOrdersService } from '../cargo-orders.service';
import { CargoTrackingService } from '../cargo-tracking.service';

class CreateCargoOrderRequestDto extends createZodDto(CreateCargoOrderRequestSchema) {}
class CargoQuoteRequestDto extends createZodDto(CargoQuoteRequestSchema) {}
class IssueCargoQuoteRequestDto extends createZodDto(IssueCargoQuoteRequestSchema) {}
class AcceptCargoQuoteRequestDto extends createZodDto(AcceptCargoQuoteRequestSchema) {}
class ReasonRequestDto extends createZodDto(ReasonRequestSchema) {}
class CargoSettingsDto extends createZodDto(CargoSettingsSchema) {}
class ContractCargoOrderRequestDto extends createZodDto(ContractCargoOrderRequestSchema) {}
class AssignCargoRequestDto extends createZodDto(AssignCargoRequestSchema) {}
class QuickCargoSaleRequestDto extends createZodDto(QuickCargoSaleRequestSchema) {}
class CargoLoadingRequestDto extends createZodDto(CargoLoadingRequestSchema) {}

const idempotencyKey = (key: string | undefined): string => {
  const parsed = IdempotencyKeySchema.safeParse(key);
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', 'Falta la cabecera Idempotency-Key o no es válida', 400);
  }
  return parsed.data;
};

/**
 * Pedidos de carga y de vehículos, y su cotización (Fase 10.1; módulo CARGO o VEHICLE_TRANSPORT; cada renglón exige
 * el de su tipo). Registrar, cotizar, anotar la aceptación, contratar (10.2a) y la venta rápida (10.2b) son
 * NEW_COMMERCIAL (no con la empresa suspendida); calcular, buscar y ver, READ; rechazar y anular, AFTER_SALES (no crean
 * obligaciones); los ajustes, CONFIGURE. Asignar a un viaje, aprobar, rechazar y liberar la asignación (10.2b) cumplen
 * lo ya contratado: FULFILL (también con la empresa suspendida), como cargar, deshacer la carga y descargar (10.3a).
 * El seguimiento interno y la carga del viaje (10.3a), READ.
 */
@ApiTags('cargo')
@RequiresModule('CARGO', 'VEHICLE_TRANSPORT')
@Controller({ version: '1' })
export class CargoOrdersController {
  constructor(
    private readonly service: CargoOrdersService,
    private readonly assignments: CargoAssignmentsService,
    private readonly tracking: CargoTrackingService,
  ) {}

  @Get('cargo-settings')
  @Protected('cargo.configure', 'READ')
  settings(): Promise<CargoSettings> {
    return this.service.settings();
  }

  @Put('cargo-settings')
  @Protected('cargo.configure', 'CONFIGURE')
  updateSettings(@Body() body: CargoSettingsDto): Promise<CargoSettings> {
    return this.service.updateSettings(body);
  }

  /** `Idempotency-Key` obligatoria: 201 al registrar; 200 (y `Idempotent-Replayed: true`) al repetir la petición. */
  @Post('cargo-orders')
  @Protected('cargo.quote', 'NEW_COMMERCIAL')
  async create(
    @Headers(IDEMPOTENCY_KEY_HEADER) key: string | undefined,
    @Body() body: CreateCargoOrderRequestDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CargoOrder> {
    const { order, replayed } = await this.service.create(
      idempotencyKey(key),
      body as CreateCargoOrderRequest,
    );
    if (replayed) {
      res.status(200);
      res.setHeader('Idempotent-Replayed', 'true');
    }
    return order;
  }

  @Get('cargo-orders')
  @Protected('cargo.read', 'READ')
  async list(@Query() query: Record<string, unknown>): Promise<CargoOrdersResponse> {
    const parsed = CargoOrdersQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', parsed.error.issues[0]?.message ?? 'Búsqueda no válida', 400);
    }
    return { orders: await this.service.list(parsed.data) };
  }

  @Get('cargo-orders/:id')
  @Protected('cargo.read', 'READ')
  get(@Param('id') id: string): Promise<CargoOrder> {
    return this.service.get(id);
  }

  @Post('cargo-orders/:id/quotes/preview')
  @HttpCode(200)
  @Protected('cargo.quote', 'READ')
  preview(@Param('id') id: string, @Body() body: CargoQuoteRequestDto): Promise<CargoPricing> {
    return this.service.preview(id, body);
  }

  @Post('cargo-orders/:id/quotes')
  @HttpCode(200)
  @Protected('cargo.quote', 'NEW_COMMERCIAL')
  issue(@Param('id') id: string, @Body() body: IssueCargoQuoteRequestDto): Promise<CargoOrder> {
    return this.service.issue(id, body as IssueCargoQuoteRequest);
  }

  @Post('cargo-orders/:id/quotes/:version/accept')
  @HttpCode(200)
  @Protected('cargo.quote', 'NEW_COMMERCIAL')
  accept(
    @Param('id') id: string,
    @Param('version', ParseIntPipe) version: number,
    @Body() body: AcceptCargoQuoteRequestDto,
  ): Promise<CargoOrder> {
    return this.service.accept(id, version, body as AcceptCargoQuoteRequest);
  }

  @Post('cargo-orders/:id/quotes/:version/reject')
  @HttpCode(200)
  @Protected('cargo.quote', 'AFTER_SALES')
  reject(
    @Param('id') id: string,
    @Param('version', ParseIntPipe) version: number,
    @Body() body: ReasonRequestDto,
  ): Promise<CargoOrder> {
    return this.service.reject(id, version, body.reason);
  }

  /** `Idempotency-Key` obligatoria: al repetir la petición, el mismo pedido y `Idempotent-Replayed: true`. */
  @Post('cargo-orders/:id/contract')
  @HttpCode(200)
  @Protected('cargo.contract', 'NEW_COMMERCIAL')
  async contract(
    @Param('id') id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: string | undefined,
    @Body() body: ContractCargoOrderRequestDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CargoOrder> {
    const { order, replayed } = await this.service.contract(
      id,
      idempotencyKey(key),
      body as ContractCargoOrderRequest,
    );
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return order;
  }

  /** F10-Q2: cotizar, contratar y asignar un pedido de vehículos en un paso. `Idempotency-Key` obligatoria. */
  @Post('cargo-orders/:id/quick-sale')
  @HttpCode(200)
  @Protected('cargo.quote', 'NEW_COMMERCIAL')
  async quickSale(
    @Param('id') id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: string | undefined,
    @Body() body: QuickCargoSaleRequestDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CargoOrder> {
    const { order, replayed } = await this.service.quickSale(
      id,
      idempotencyKey(key),
      body as QuickCargoSaleRequest,
    );
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return order;
  }

  /** Asigna renglones del pedido contratado a un viaje: todos o ninguno. */
  @Post('cargo-orders/:id/assignments')
  @HttpCode(200)
  @Protected('cargo.assign', 'FULFILL')
  async assign(@Param('id') id: string, @Body() body: AssignCargoRequestDto): Promise<CargoOrder> {
    await this.assignments.assign(id, body as AssignCargoRequest);
    return this.service.get(id);
  }

  @Post('cargo-orders/:id/assignments/:assignmentId/approve')
  @HttpCode(200)
  @Protected('cargo.assignment.approve', 'FULFILL')
  async approve(@Param('id') id: string, @Param('assignmentId') assignmentId: string): Promise<CargoOrder> {
    await this.assignments.approve(id, assignmentId);
    return this.service.get(id);
  }

  @Post('cargo-orders/:id/assignments/:assignmentId/reject')
  @HttpCode(200)
  @Protected('cargo.assignment.approve', 'FULFILL')
  async rejectAssignment(
    @Param('id') id: string,
    @Param('assignmentId') assignmentId: string,
    @Body() body: ReasonRequestDto,
  ): Promise<CargoOrder> {
    await this.assignments.reject(id, assignmentId, body.reason);
    return this.service.get(id);
  }

  @Post('cargo-orders/:id/assignments/:assignmentId/release')
  @HttpCode(200)
  @Protected('cargo.assign', 'FULFILL')
  async release(
    @Param('id') id: string,
    @Param('assignmentId') assignmentId: string,
    @Body() body: ReasonRequestDto,
  ): Promise<CargoOrder> {
    await this.assignments.release(id, assignmentId, body.reason);
    return this.service.get(id);
  }

  /** Carga en la parada de origen, con el viaje ahí y antes de que salga (10.3a). */
  @Post('cargo-orders/:id/assignments/:assignmentId/load')
  @HttpCode(200)
  @Protected('cargo.load', 'FULFILL')
  async load(
    @Param('id') id: string,
    @Param('assignmentId') assignmentId: string,
    @Body() body: CargoLoadingRequestDto,
  ): Promise<CargoOrder> {
    await this.assignments.load(id, assignmentId, body.notes ?? null);
    return this.service.get(id);
  }

  /** Deshace la carga (con motivo) antes de que el viaje salga. */
  @Post('cargo-orders/:id/assignments/:assignmentId/revert-load')
  @HttpCode(200)
  @Protected('cargo.load', 'FULFILL')
  async revertLoad(
    @Param('id') id: string,
    @Param('assignmentId') assignmentId: string,
    @Body() body: ReasonRequestDto,
  ): Promise<CargoOrder> {
    await this.assignments.revertLoad(id, assignmentId, body.reason);
    return this.service.get(id);
  }

  /** Descarga en la parada de destino, con el viaje ya llegado. */
  @Post('cargo-orders/:id/assignments/:assignmentId/unload')
  @HttpCode(200)
  @Protected('cargo.load', 'FULFILL')
  async unload(
    @Param('id') id: string,
    @Param('assignmentId') assignmentId: string,
    @Body() body: CargoLoadingRequestDto,
  ): Promise<CargoOrder> {
    await this.assignments.unload(id, assignmentId, body.notes ?? null);
    return this.service.get(id);
  }

  @Get('cargo-orders/:id/tracking')
  @Protected('cargo.read', 'READ')
  trackingOf(@Param('id') id: string): Promise<CargoTracking> {
    return this.tracking.history(id);
  }

  /** La carga del viaje, parada por parada. */
  @Get('cargo-trips/:tripId')
  @Protected('cargo.read', 'READ')
  tripCargo(@Param('tripId') tripId: string): Promise<TripCargo> {
    return this.tracking.trip(tripId);
  }

  @Post('cargo-orders/:id/cancel')
  @HttpCode(200)
  @Protected('cargo.quote', 'AFTER_SALES')
  cancel(@Param('id') id: string, @Body() body: ReasonRequestDto): Promise<CargoOrder> {
    return this.service.cancel(id, body.reason);
  }
}
