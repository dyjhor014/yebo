import { Module } from '@nestjs/common';
import { CoreModule } from './infrastructure/core.module';
import { HealthModule } from './modules/health/health.module';
import { ClockModule } from './modules/identity/clock.module';
import { MeteringWorkerModule } from './modules/metering/metering.worker';
import { TenantLifecycleWorkerModule } from './modules/platform-admin/tenant-lifecycle.worker';
import { TripSchedulesWorkerModule } from './modules/trips/schedules.worker';
import { BookingExpiryWorkerModule } from './modules/bookings/bookings.worker';

/**
 * Proceso worker (BullMQ). Expone solo health interno.
 * Los procesadores (outbox relay, notificaciones, facturación, expiraciones) se registran en sus fases.
 * Fase 4.3a: job de estados del tenant. Fase 4.4: job de snapshots diarios de medición. Fase 7.3b: job diario de
 * programaciones (genera los viajes hasta el horizonte). Fase 8.2: vencimiento de las retenciones, cada minuto.
 */
@Module({
  imports: [
    CoreModule,
    ClockModule,
    HealthModule.forService('worker'),
    TenantLifecycleWorkerModule,
    MeteringWorkerModule,
    TripSchedulesWorkerModule,
    BookingExpiryWorkerModule,
  ],
})
export class WorkerModule {}
