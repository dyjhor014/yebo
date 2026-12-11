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
  CargoOrdersQuerySchema,
  CargoQuoteRequestSchema,
  CargoSettingsSchema,
  CreateCargoOrderRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKeySchema,
  IssueCargoQuoteRequestSchema,
  ReasonRequestSchema,
  type AcceptCargoQuoteRequest,
  type CargoOrder,
  type CargoOrdersResponse,
  type CargoPricing,
  type CargoSettings,
  type CreateCargoOrderRequest,
  type IssueCargoQuoteRequest,
} from '@yebo/contracts';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { AppError } from '../../../common/errors/app-error';
import { Protected, RequiresModule } from '../../access/route-policy';
import { CargoOrdersService } from '../cargo-orders.service';

class CreateCargoOrderRequestDto extends createZodDto(CreateCargoOrderRequestSchema) {}
class CargoQuoteRequestDto extends createZodDto(CargoQuoteRequestSchema) {}
class IssueCargoQuoteRequestDto extends createZodDto(IssueCargoQuoteRequestSchema) {}
class AcceptCargoQuoteRequestDto extends createZodDto(AcceptCargoQuoteRequestSchema) {}
class ReasonRequestDto extends createZodDto(ReasonRequestSchema) {}
class CargoSettingsDto extends createZodDto(CargoSettingsSchema) {}

/**
 * Pedidos de carga y de vehículos, y su cotización (Fase 10.1; módulo CARGO o VEHICLE_TRANSPORT; cada renglón exige
 * el de su tipo). Registrar, cotizar y anotar la aceptación son NEW_COMMERCIAL (no con la empresa suspendida); calcular,
 * buscar y ver, READ; rechazar y anular, AFTER_SALES (no crean obligaciones); los ajustes, CONFIGURE.
 */
@ApiTags('cargo')
@RequiresModule('CARGO', 'VEHICLE_TRANSPORT')
@Controller({ version: '1' })
export class CargoOrdersController {
  constructor(private readonly service: CargoOrdersService) {}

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
    const parsed = IdempotencyKeySchema.safeParse(key);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', 'Falta la cabecera Idempotency-Key o no es válida', 400);
    }
    const { order, replayed } = await this.service.create(parsed.data, body as CreateCargoOrderRequest);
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

  @Post('cargo-orders/:id/cancel')
  @HttpCode(200)
  @Protected('cargo.quote', 'AFTER_SALES')
  cancel(@Param('id') id: string, @Body() body: ReasonRequestDto): Promise<CargoOrder> {
    return this.service.cancel(id, body.reason);
  }
}
