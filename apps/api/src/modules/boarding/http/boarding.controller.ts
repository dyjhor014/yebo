import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  BoardRequestSchema,
  BoardingSearchRequestSchema,
  BoardingTripsQuerySchema,
  DenyBoardingRequestSchema,
  RevertTimeRequestSchema,
  ScanBoardingRequestSchema,
  UndoBoardingRequestSchema,
  type BoardRequest,
  type BoardingPassenger,
  type BoardingSearchResponse,
  type BoardingTripsResponse,
  type BoardingView,
  type CareListResponse,
} from '@yebo/contracts';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AppError } from '../../../common/errors/app-error';
import { Protected, RequiresModule } from '../../access/route-policy';
import { BoardingService } from '../boarding.service';

class BoardRequestDto extends createZodDto(BoardRequestSchema) {}
class ScanBoardingRequestDto extends createZodDto(ScanBoardingRequestSchema) {}
class DenyBoardingRequestDto extends createZodDto(DenyBoardingRequestSchema) {}
class UndoBoardingRequestDto extends createZodDto(UndoBoardingRequestSchema) {}
class RevertTimeRequestDto extends createZodDto(RevertTimeRequestSchema) {}
class BoardingSearchRequestDto extends createZodDto(BoardingSearchRequestSchema) {}
const StopQuery = z.object({ stopSeq: z.coerce.number().int().min(0).max(49).optional() }).strict();

/**
 * Embarque en línea (Fase 8.5; módulo PASSENGERS), todo con `boarding.manage`. Categoría FULFILL: también con la empresa
 * suspendida (cumplir lo vendido). Consultar, READ. Los viajes del día y las horas reales valen también con solo PARCELS
 * (F9-Q12: la salida despacha sus traslados) o solo con la carga (10.2b: la salida libera la carga sin aprobar).
 */
@ApiTags('trips/:tripId/boarding')
@Controller({ version: '1' })
@RequiresModule('PASSENGERS')
export class BoardingController {
  constructor(private readonly service: BoardingService) {}

  /** Viajes que embarcan ese día (8.6c), para quien embarca sin gestionar viajes. */
  @Get('boarding/trips')
  @RequiresModule('PASSENGERS', 'PARCELS', 'CARGO', 'VEHICLE_TRANSPORT')
  @Protected('boarding.manage', 'READ')
  async trips(@Query() query: Record<string, unknown>): Promise<BoardingTripsResponse> {
    const parsed = BoardingTripsQuerySchema.safeParse(query);
    if (!parsed.success) throw new AppError('VALIDATION_FAILED', 'Fecha no válida', 400);
    return { trips: await this.service.trips(parsed.data.date) };
  }

  /** `?stopSeq=0`: solo los pasajeros que suben en esa parada. */
  @Get('trips/:tripId/boarding')
  @RequiresModule('PASSENGERS', 'PARCELS', 'CARGO', 'VEHICLE_TRANSPORT')
  @Protected('boarding.manage', 'READ')
  view(@Param('tripId') tripId: string, @Query() query: Record<string, unknown>): Promise<BoardingView> {
    const parsed = StopQuery.safeParse(query);
    if (!parsed.success) throw new AppError('VALIDATION_FAILED', 'Parada no válida', 400);
    return this.service.view(tripId, parsed.data.stopSeq);
  }

  @Post('trips/:tripId/boarding/search')
  @HttpCode(200)
  @Protected('boarding.manage', 'READ')
  async search(
    @Param('tripId') tripId: string,
    @Body() body: BoardingSearchRequestDto,
  ): Promise<BoardingSearchResponse> {
    return { passengers: await this.service.search(tripId, body) };
  }

  /** Lee un QR sin embarcar (8.6c): las mismas comprobaciones que embarcar, sin dejar registro. */
  @Post('trips/:tripId/boarding/scan')
  @HttpCode(200)
  @Protected('boarding.manage', 'READ')
  scan(@Param('tripId') tripId: string, @Body() body: ScanBoardingRequestDto): Promise<BoardingPassenger> {
    return this.service.scan(tripId, body);
  }

  @Post('trips/:tripId/boarding')
  @HttpCode(200)
  @Protected('boarding.manage', 'FULFILL')
  board(@Param('tripId') tripId: string, @Body() body: BoardRequestDto): Promise<BoardingPassenger> {
    return this.service.board(tripId, body as BoardRequest);
  }

  @Post('trips/:tripId/boarding/deny')
  @HttpCode(200)
  @Protected('boarding.manage', 'FULFILL')
  deny(@Param('tripId') tripId: string, @Body() body: DenyBoardingRequestDto): Promise<BoardingPassenger> {
    return this.service.deny(tripId, body);
  }

  @Post('trips/:tripId/boarding/undo')
  @HttpCode(200)
  @Protected('boarding.manage', 'FULFILL')
  undo(@Param('tripId') tripId: string, @Body() body: UndoBoardingRequestDto): Promise<BoardingPassenger> {
    return this.service.undo(tripId, body);
  }

  /** Gestantes con consentimiento vigente; cada consulta queda en el registro de accesos. */
  @Get('trips/:tripId/boarding/care')
  @Protected('boarding.manage', 'READ')
  care(@Param('tripId') tripId: string): Promise<CareListResponse> {
    return this.service.careList(tripId);
  }

  @Post('trips/:tripId/stops/:seq/arrive')
  @RequiresModule('PASSENGERS', 'PARCELS', 'CARGO', 'VEHICLE_TRANSPORT')
  @HttpCode(200)
  @Protected('boarding.manage', 'FULFILL')
  arrive(@Param('tripId') tripId: string, @Param('seq', ParseIntPipe) seq: number): Promise<BoardingView> {
    return this.service.arrive(tripId, seq);
  }

  @Post('trips/:tripId/stops/:seq/depart')
  @RequiresModule('PASSENGERS', 'PARCELS', 'CARGO', 'VEHICLE_TRANSPORT')
  @HttpCode(200)
  @Protected('boarding.manage', 'FULFILL')
  depart(@Param('tripId') tripId: string, @Param('seq', ParseIntPipe) seq: number): Promise<BoardingView> {
    return this.service.depart(tripId, seq);
  }

  /** Revierte la última llegada o salida registrada por error (P19; `boarding.correct`). */
  @Post('trips/:tripId/stops/revert-last')
  @RequiresModule('PASSENGERS', 'PARCELS', 'CARGO', 'VEHICLE_TRANSPORT')
  @HttpCode(200)
  @Protected('boarding.correct', 'FULFILL')
  revert(@Param('tripId') tripId: string, @Body() body: RevertTimeRequestDto): Promise<BoardingView> {
    return this.service.revertLast(tripId, body.reason);
  }
}
