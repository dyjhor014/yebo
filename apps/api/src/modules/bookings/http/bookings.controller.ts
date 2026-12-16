import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  UpdateBookingSettingsSchema,
  BookingsQuerySchema,
  CancelBookingRequestSchema,
  ConfirmBookingRequestSchema,
  CreateBookingRequestSchema,
  ExchangeBookingRequestSchema,
  IDEMPOTENCY_KEY_HEADER,
  IdempotencyKeySchema,
  type Booking,
  type BookingSettings,
  type UpdateBookingSettings,
  type BookingsResponse,
  type ConfirmBookingRequest,
  type ExchangeBookingRequest,
} from '@yebo/contracts';
import type { Response } from 'express';
import { createZodDto } from 'nestjs-zod';
import { AppError } from '../../../common/errors/app-error';
import { Protected, RequiresModule } from '../../access/route-policy';
import { BookingChangesService } from '../booking-changes.service';
import { BookingsService } from '../bookings.service';

class CreateBookingRequestDto extends createZodDto(CreateBookingRequestSchema) {}
class CancelBookingRequestDto extends createZodDto(CancelBookingRequestSchema) {}
class ConfirmBookingRequestDto extends createZodDto(ConfirmBookingRequestSchema) {}
class ExchangeBookingRequestDto extends createZodDto(ExchangeBookingRequestSchema) {}
class BookingSettingsDto extends createZodDto(UpdateBookingSettingsSchema) {}

/**
 * Reservas y retenciones (Fase 8.2; módulo PASSENGERS). `bookings.manage` reserva, ve y anula retenciones;
 * `bookings.configure` fija los ajustes de la venta. Categorías: reservar, NEW_COMMERCIAL (no con la empresa
 * suspendida); ver, READ; anular una retención, AFTER_SALES (libera lugares también con la empresa suspendida);
 * ajustes, CONFIGURE. Confirmar con el pago y emitir los boletos (8.3): NEW_COMMERCIAL; el descuento manual exige
 * además `sales.discount`. Anular y cambiar boletos pagados (8.4): `tickets.cancel` y `tickets.exchange`, AFTER_SALES.
 */
@ApiTags('bookings')
@Controller({ version: '1' })
@RequiresModule('PASSENGERS')
export class BookingsController {
  constructor(
    private readonly service: BookingsService,
    private readonly changes: BookingChangesService,
  ) {}

  /** `Idempotency-Key` obligatoria: 201 al crear; 200 (y `Idempotent-Replayed: true`) al repetir la misma petición. */
  @Post('bookings')
  @Protected('bookings.manage', 'NEW_COMMERCIAL')
  async create(
    @Headers(IDEMPOTENCY_KEY_HEADER) key: string | undefined,
    @Body() body: CreateBookingRequestDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Booking> {
    const { booking, replayed } = await this.service.create(idempotencyKey(key), body);
    if (replayed) {
      res.status(200);
      res.setHeader('Idempotent-Replayed', 'true');
    }
    return booking;
  }

  /**
   * Confirma la retención con el pago completo y emite un boleto por pasajero (8.3). `Idempotency-Key` obligatoria:
   * el reintento con la misma clave devuelve la misma reserva confirmada (`Idempotent-Replayed: true`).
   */
  @Post('bookings/:id/confirm')
  @HttpCode(200)
  @Protected('bookings.manage', 'NEW_COMMERCIAL')
  async confirm(
    @Param('id') id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: string | undefined,
    @Body() body: ConfirmBookingRequestDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Booking> {
    const { booking, replayed } = await this.service.confirm(
      id,
      idempotencyKey(key),
      body as ConfirmBookingRequest,
    );
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return booking;
  }

  /** `?tripId=…`: las reservas del viaje, las más recientes primero (hasta 200). */
  @Get('bookings')
  @Protected('bookings.manage', 'READ')
  async list(@Query() query: Record<string, unknown>): Promise<BookingsResponse> {
    const parsed = BookingsQuerySchema.safeParse(query);
    if (!parsed.success) throw new AppError('VALIDATION_FAILED', 'Indica el viaje (tripId)', 400);
    return { bookings: await this.service.list(parsed.data.tripId) };
  }

  @Get('bookings/:id')
  @Protected('bookings.manage', 'READ')
  get(@Param('id') id: string): Promise<Booking> {
    return this.service.get(id);
  }

  /** Anula una retención o, con `tickets.cancel`, una reserva confirmada con todos sus boletos (8.4). */
  @Post('bookings/:id/cancel')
  @HttpCode(200)
  @Protected('bookings.manage', 'AFTER_SALES')
  cancel(@Param('id') id: string, @Body() body: CancelBookingRequestDto): Promise<Booking> {
    return this.changes.cancelBooking(id, body.reason);
  }

  /** Anula un boleto pagado antes de la salida (8.4). Devuelve su reserva. */
  @Post('tickets/:id/cancel')
  @HttpCode(200)
  @Protected('tickets.cancel', 'AFTER_SALES')
  cancelTicket(@Param('id') id: string, @Body() body: CancelBookingRequestDto): Promise<Booking> {
    return this.changes.cancelTicket(id, body.reason);
  }

  /**
   * Cambia pasajeros de una reserva confirmada a otro viaje, tramo o lugar (8.4). `Idempotency-Key` obligatoria.
   * Devuelve la reserva nueva (201; el reintento, 200 e `Idempotent-Replayed: true`).
   */
  @Post('bookings/:id/exchange')
  @Protected('tickets.exchange', 'AFTER_SALES')
  async exchange(
    @Param('id') id: string,
    @Headers(IDEMPOTENCY_KEY_HEADER) key: string | undefined,
    @Body() body: ExchangeBookingRequestDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<Booking> {
    const { booking, replayed } = await this.changes.exchange(
      id,
      idempotencyKey(key),
      body as ExchangeBookingRequest,
    );
    if (replayed) {
      res.status(200);
      res.setHeader('Idempotent-Replayed', 'true');
    }
    return booking;
  }

  /** Lo necesita quien vende (datos exigidos y cobro del infante). */
  @Get('booking-settings')
  @Protected('bookings.manage', 'READ')
  settings(): Promise<BookingSettings> {
    return this.service.settings();
  }

  @Put('booking-settings')
  @Protected('bookings.configure', 'CONFIGURE')
  updateSettings(@Body() body: BookingSettingsDto): Promise<BookingSettings> {
    return this.service.updateSettings(body as UpdateBookingSettings);
  }
}

/** La cabecera `Idempotency-Key`, obligatoria y con su formato. */
function idempotencyKey(key: string | undefined): string {
  const parsed = IdempotencyKeySchema.safeParse(key);
  if (!parsed.success) {
    throw new AppError(
      'VALIDATION_FAILED',
      key === undefined
        ? 'Falta la cabecera Idempotency-Key'
        : (parsed.error.issues[0]?.message ?? 'Idempotency-Key no válida'),
      400,
    );
  }
  return parsed.data;
}
