-- Fase 8.3 · Cierre de la venta a la hora de salida (P12 del responsable, 2026-11-28).
--   tenant_settings.counter_grace_minutes: cuánto después de la salida programada de la parada de subida sigue vendiendo
--     el mostrador (retrasos), de 0 (por defecto) a 720 minutos. En línea y agencia cierran siempre a la hora programada.
--
-- Reversión (como yebo_owner):
--   ALTER TABLE "tenant_settings" DROP CONSTRAINT "tenant_settings_counter_grace", DROP COLUMN "counter_grace_minutes";
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261128010000_fase8_3_departure_cutoff';
ALTER TABLE "tenant_settings" ADD COLUMN "counter_grace_minutes" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "tenant_settings"
  ADD CONSTRAINT "tenant_settings_counter_grace" CHECK ("counter_grace_minutes" BETWEEN 0 AND 720);

GRANT UPDATE ("counter_grace_minutes") ON "tenant_settings" TO yebo_app;
