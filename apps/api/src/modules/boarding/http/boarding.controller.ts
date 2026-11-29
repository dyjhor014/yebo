import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  BoardRequestSchema,
  BoardingSearchRequestSchema,
  DenyBoardingRequestSchema,
  RevertTimeRequestSchema,
  UndoBoardingRequestSchema,
  type BoardRequest,
  type BoardingPassenger,
  type BoardingSearchResponse,
  type BoardingView,
  type CareListResponse,
} from '@yebo/contracts';
import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';
import { AppError } from '../../../common/errors/app-error';
import { Protected, RequiresModule } from '../../access/route-policy';
import { BoardingService } from '../boarding.service';

class BoardRequestDto extends createZodDto(BoardRequestSchema) {}
class DenyBoardingRequestDto extends createZodDto(DenyBoardingRequestSchema) {}
class UndoBoardingRequestDto extends createZodDto(UndoBoardingRequestSchema) {}
class RevertTimeRequestDto extends createZodDto(RevertTimeRequestSchema) {}
class BoardingSearchRequestDto extends createZodDto(BoardingSearchRequestSchema) {}
const StopQuery = z.object({ stopSeq: z.coerce.number().int().min(0).max(49).optional() }).strict();

/**
 * Embarque en línea (Fase 8.5; módulo PASSENGERS), todo con `boarding.manage`. Categoría FULFILL: también con la empresa
 * suspendida (cumplir lo vendido). Consultar, READ.
 */
@ApiTags('boarding')
@Controller({ version: '1', path: 'trips/:tripId' })
@RequiresModule('PASSENGERS')
export class BoardingController {
  constructor(private readonly service: BoardingService) {}

  /** `?stopSeq=0`: solo los pasajeros que suben en esa parada. */
  @Get('boarding')
  @Protected('boarding.manage', 'READ')
  view(@Param('tripId') tripId: string, @Query() query: Record<string, unknown>): Promise<BoardingView> {
    const parsed = StopQuery.safeParse(query);
    if (!parsed.success) throw new AppError('VALIDATION_FAILED', 'Parada no válida', 400);
    return this.service.view(tripId, parsed.data.stopSeq);
  }

  @Post('boarding/search')
  @HttpCode(200)
  @Protected('boarding.manage', 'READ')
  async search(
    @Param('tripId') tripId: string,
    @Body() body: BoardingSearchRequestDto,
  ): Promise<BoardingSearchResponse> {
    return { passengers: await this.service.search(tripId, body) };
  }

  @Post('boarding')
  @HttpCode(200)
  @Protected('boarding.manage', 'FULFILL')
  board(@Param('tripId') tripId: string, @Body() body: BoardRequestDto): Promise<BoardingPassenger> {
    return this.service.board(tripId, body as BoardRequest);
  }

  @Post('boarding/deny')
  @HttpCode(200)
  @Protected('boarding.manage', 'FULFILL')
  deny(@Param('tripId') tripId: string, @Body() body: DenyBoardingRequestDto): Promise<BoardingPassenger> {
    return this.service.deny(tripId, body);
  }

  @Post('boarding/undo')
  @HttpCode(200)
  @Protected('boarding.manage', 'FULFILL')
  undo(@Param('tripId') tripId: string, @Body() body: UndoBoardingRequestDto): Promise<BoardingPassenger> {
    return this.service.undo(tripId, body);
  }

  /** Gestantes con consentimiento vigente; cada consulta queda en el registro de accesos. */
  @Get('boarding/care')
  @Protected('boarding.manage', 'READ')
  care(@Param('tripId') tripId: string): Promise<CareListResponse> {
    return this.service.careList(tripId);
  }

  @Post('stops/:seq/arrive')
  @HttpCode(200)
  @Protected('boarding.manage', 'FULFILL')
  arrive(@Param('tripId') tripId: string, @Param('seq', ParseIntPipe) seq: number): Promise<BoardingView> {
    return this.service.arrive(tripId, seq);
  }

  @Post('stops/:seq/depart')
  @HttpCode(200)
  @Protected('boarding.manage', 'FULFILL')
  depart(@Param('tripId') tripId: string, @Param('seq', ParseIntPipe) seq: number): Promise<BoardingView> {
    return this.service.depart(tripId, seq);
  }

  /** Revierte la última llegada o salida registrada por error (P19; `boarding.correct`). */
  @Post('stops/revert-last')
  @HttpCode(200)
  @Protected('boarding.correct', 'FULFILL')
  revert(@Param('tripId') tripId: string, @Body() body: RevertTimeRequestDto): Promise<BoardingView> {
    return this.service.revertLast(tripId, body.reason);
  }
}
