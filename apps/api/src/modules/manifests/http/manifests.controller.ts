import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { IssueManifestRequestSchema, type Manifest, type ManifestsResponse } from '@yebo/contracts';
import { createZodDto } from 'nestjs-zod';
import { Protected, RequiresModule } from '../../access/route-policy';
import { ManifestsService } from '../manifests.service';

class IssueManifestRequestDto extends createZodDto(IssueManifestRequestSchema) {}

/**
 * Manifiesto de pasajeros (Fase 8.5; módulo PASSENGERS), con `manifests.issue` (sensible: documentos completos). Emitir,
 * FULFILL (también con la empresa suspendida); ver, READ.
 */
@ApiTags('manifests')
@Controller({ version: '1' })
@RequiresModule('PASSENGERS')
export class ManifestsController {
  constructor(private readonly service: ManifestsService) {}

  @Post('trips/:tripId/manifests')
  @Protected('manifests.issue', 'FULFILL')
  issue(@Param('tripId') tripId: string, @Body() body: IssueManifestRequestDto): Promise<Manifest> {
    return this.service.issue(tripId, body);
  }

  @Get('trips/:tripId/manifests')
  @Protected('manifests.issue', 'READ')
  async list(@Param('tripId') tripId: string): Promise<ManifestsResponse> {
    return { manifests: await this.service.list(tripId) };
  }

  @Get('manifests/:id')
  @Protected('manifests.issue', 'READ')
  get(@Param('id') id: string): Promise<Manifest> {
    return this.service.get(id);
  }
}
