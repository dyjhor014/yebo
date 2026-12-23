import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  IssueCargoManifestRequestSchema,
  RefundCargoOrderRequestSchema,
  type CargoManifest,
  type CargoManifestsResponse,
  type CargoOrder,
  type IssueCargoManifestRequest,
  type RefundCargoOrderRequest,
} from '@yebo/contracts';
import { createZodDto } from 'nestjs-zod';
import { Protected, RequiresModule } from '../../access/route-policy';
import { CargoManifestsService } from '../cargo-manifests.service';
import { CargoOrdersService } from '../cargo-orders.service';
import { CargoRefundsService } from '../cargo-refunds.service';

class RefundCargoOrderRequestDto extends createZodDto(RefundCargoOrderRequestSchema) {}
class IssueCargoManifestRequestDto extends createZodDto(IssueCargoManifestRequestSchema) {}

/**
 * Fase 10.3c. Anular un pedido contratado con su devolución (`cargo.refund`, sensible; AFTER_SALES, como anular boletos)
 * y el manifiesto de carga y de vehículos (`cargo.manifest`, sensible: documentos completos). Emitir el manifiesto,
 * FULFILL (también con la empresa suspendida); verlo, READ.
 */
@ApiTags('cargo')
@RequiresModule('CARGO', 'VEHICLE_TRANSPORT')
@Controller({ version: '1' })
export class CargoRefundsManifestsController {
  constructor(
    private readonly refunds: CargoRefundsService,
    private readonly manifests: CargoManifestsService,
    private readonly orders: CargoOrdersService,
  ) {}

  @Post('cargo-orders/:id/refund')
  @HttpCode(200)
  @Protected('cargo.refund', 'AFTER_SALES')
  async refund(@Param('id') id: string, @Body() body: RefundCargoOrderRequestDto): Promise<CargoOrder> {
    await this.refunds.refund(id, body as RefundCargoOrderRequest);
    return this.orders.get(id);
  }

  @Post('trips/:tripId/cargo-manifests')
  @Protected('cargo.manifest', 'FULFILL')
  issue(@Param('tripId') tripId: string, @Body() body: IssueCargoManifestRequestDto): Promise<CargoManifest> {
    return this.manifests.issue(tripId, body as IssueCargoManifestRequest);
  }

  @Get('trips/:tripId/cargo-manifests')
  @Protected('cargo.manifest', 'READ')
  async list(@Param('tripId') tripId: string): Promise<CargoManifestsResponse> {
    return { manifests: await this.manifests.list(tripId) };
  }

  @Get('cargo-manifests/:id')
  @Protected('cargo.manifest', 'READ')
  get(@Param('id') id: string): Promise<CargoManifest> {
    return this.manifests.get(id);
  }
}
