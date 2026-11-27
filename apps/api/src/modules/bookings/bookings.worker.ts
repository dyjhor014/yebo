import { BullModule, InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, Module, type OnApplicationBootstrap } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { FleetContext } from '../fleet/fleet-context';
import { InventoryService } from '../inventory/inventory.service';
import { TenancyModule } from '../tenancy/tenancy.module';
import { BookingExpiryRunner, type BookingExpirySummary } from './booking-expiry.runner';
import { BookingExpiryService } from './booking-expiry.service';

export const BOOKING_EXPIRY_QUEUE = 'booking-expiry';
/** Cada minuto (F8-Q5: la retención dura de 5 a 60 minutos). Cada venta del viaje también vence las suyas. */
export const BOOKING_EXPIRY_EVERY_MS = 60_000;

/** Job que vence las retenciones (Fase 8.2). Un único planificador repetible, idempotente entre réplicas. */
@Processor(BOOKING_EXPIRY_QUEUE, { concurrency: 1 })
export class BookingExpiryProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger(BookingExpiryProcessor.name);

  constructor(
    @InjectQueue(BOOKING_EXPIRY_QUEUE) private readonly queue: Queue,
    private readonly runner: BookingExpiryRunner,
  ) {
    super();
  }

  async onApplicationBootstrap(): Promise<void> {
    await this.queue.upsertJobScheduler(
      'booking-expiry-run',
      { every: BOOKING_EXPIRY_EVERY_MS },
      { name: 'expire', opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
  }

  async process(): Promise<BookingExpirySummary> {
    const summary = await this.runner.runDue();
    if (summary.expired > 0 || summary.failed > 0) {
      this.logger.log({ event: 'bookings_expired', ...summary }, 'Retenciones vencidas');
    }
    return summary;
  }
}

/** Módulo del WORKER para el job de vencimiento. Sin controladores. */
@Module({
  imports: [BullModule.registerQueue({ name: BOOKING_EXPIRY_QUEUE }), TenancyModule],
  providers: [
    FleetContext,
    InventoryService,
    BookingExpiryService,
    BookingExpiryRunner,
    BookingExpiryProcessor,
  ],
})
export class BookingExpiryWorkerModule {}
