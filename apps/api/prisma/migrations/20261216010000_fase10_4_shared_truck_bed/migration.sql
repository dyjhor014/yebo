-- Fase 10.4 · Tolva compartida (plan de la Fase 10: F10-Q12; P6).
--   zone_kind gana TRUCK_BED: una zona por cantidad con PERSONS y WEIGHT_KG. Cada pasajero ocupa una persona y el peso por
--     persona de la empresa; la carga, su peso. Los dos compiten por los mismos kilos, tramo por tramo.
--   tenant_settings.passenger_weight_kg: ese peso por persona (1 a 300 kg). NULL hasta que la empresa lo fija: sin él no se
--     venden pasajes en la tolva. Lo ya vendido conserva la cantidad que ocupó (pool_allocations.quantity).
--
-- Reversión (como yebo_owner; antes, comprobar que ningún plano publicado ni borrador usa TRUCK_BED):
--   ALTER TABLE "tenant_settings" DROP CONSTRAINT "tenant_settings_passenger_weight", DROP COLUMN "passenger_weight_kg";
--   -- El valor TRUCK_BED del enum queda (PostgreSQL no quita valores); sin planos que lo usen no tiene efecto.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261216010000_fase10_4_shared_truck_bed';
ALTER TYPE "zone_kind" ADD VALUE 'TRUCK_BED';

ALTER TABLE "tenant_settings" ADD COLUMN "passenger_weight_kg" DECIMAL(6,3);

ALTER TABLE "tenant_settings"
  ADD CONSTRAINT "tenant_settings_passenger_weight" CHECK ("passenger_weight_kg" BETWEEN 1 AND 300);

GRANT UPDATE ("passenger_weight_kg") ON "tenant_settings" TO yebo_app;
