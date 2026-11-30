import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  DeskBoardQuerySchema,
  DeskCustomerRequestSchema,
  DeskSearchRequestSchema,
  DeskTripsQuerySchema,
  type BookingsResponse,
  type DeskBoard,
  type DeskCareConsent,
  type DeskChannelsResponse,
  type DeskCustomerRequest,
  type DeskCustomerResponse,
  type DeskTripsResponse,
} from '@yebo/contracts';
import { createZodDto } from 'nestjs-zod';
import type { ZodType } from 'zod';
import { AppError } from '../../../common/errors/app-error';
import { Protected, RequiresModule } from '../../access/route-policy';
import { BookingDeskService } from '../booking-desk.service';

class DeskCustomerRequestDto extends createZodDto(DeskCustomerRequestSchema) {}

function parse<T>(schema: ZodType<T>, query: Record<string, unknown>): T {
  const parsed = schema.safeParse(query);
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', parsed.error.issues[0]?.message ?? 'Consulta no válida', 400);
  }
  return parsed.data;
}

/**
 * Mostrador (Fase 8.6a; módulo PASSENGERS): todo con `bookings.manage` y categoría READ. El documento va en el cuerpo de
 * la búsqueda (POST) para que no quede en los registros de acceso.
 */
@ApiTags('booking-desk')
@Controller({ version: '1', path: 'booking-desk' })
@RequiresModule('PASSENGERS')
export class BookingDeskController {
  constructor(private readonly service: BookingDeskService) {}

  @Get('channels')
  @Protected('bookings.manage', 'READ')
  channels(): Promise<DeskChannelsResponse> {
    return this.service.channels();
  }

  @Get('trips')
  @Protected('bookings.manage', 'READ')
  async trips(@Query() query: Record<string, unknown>): Promise<DeskTripsResponse> {
    const q = parse(DeskTripsQuerySchema, query);
    return { trips: await this.service.trips(q.channelId, q.date) };
  }

  @Get('trips/:id')
  @Protected('bookings.manage', 'READ')
  board(@Param('id') id: string, @Query() query: Record<string, unknown>): Promise<DeskBoard> {
    return this.service.board(id, parse(DeskBoardQuerySchema, query));
  }

  @Post('customer')
  @HttpCode(200)
  @Protected('bookings.manage', 'READ')
  customer(@Body() body: DeskCustomerRequestDto): Promise<DeskCustomerResponse> {
    return this.service.customer(body as DeskCustomerRequest);
  }

  /** Por código o documento, sin saber el viaje (8.6b). El documento, en el cuerpo. */
  @Post('search')
  @HttpCode(200)
  @Protected('bookings.manage', 'READ')
  search(@Body() body: Record<string, unknown>): Promise<BookingsResponse> {
    return this.service.search(parse(DeskSearchRequestSchema, body));
  }

  @Get('care-consent')
  @Protected('bookings.manage', 'READ')
  careConsent(): Promise<DeskCareConsent> {
    return this.service.careConsent();
  }
}
