-- Fase 8.2 · Reservas y retenciones (main-flows F2; data-dictionary §8; capacity-and-inventory §5; decisiones F8-Q2 a
-- F8-Q5 y F8-Q11 a F8-Q13 del responsable, 2026-11-25).
--   idempotency_keys: clave de idempotencia por empresa y operación, guardada en la MISMA transacción que su efecto
--     (si la operación falla, no queda clave). Solo se agrega; sin purga todavía.
--   bookings: reserva de un canal; nace HOLD con vencimiento (5 a 60 minutos por empresa). Transiciones por trigger:
--     HOLD → EXPIRED | CANCELLED | CONFIRMED (8.3) y CONFIRMED → CANCELLED (8.4). No se borra.
--   booking_items: un pasajero con su lugar (recurso o zona por personas) en [origin_seq, destination_seq), el precio
--     copiado de la tarifa y la copia de sus datos declarados: el documento CIFRADO (AES-256-GCM, AAD de fila y
--     columna). Menores con acompañante y autorización de viaje (F8-Q13); la marca de gestante, cifrada y con su
--     consentimiento escrito vigente (F8-Q12). Solo cambia su estado.
--   booking_item_infants: infante en brazos (menor de 5 años) en el boleto de un adulto (F8-Q11). No cambia.
--   tenant_settings: datos opcionales que la empresa exige y cobro del infante; la retención, de 5 a 60 minutos.
--   Permisos bookings.manage y bookings.configure, en la plantilla Administrador y sus roles.
--
-- Reversión (como yebo_owner; se pierden las reservas y sus claves; antes, liberar sus asignaciones del inventario:
--   UPDATE resource_allocations / pool_allocations de holder_type BOOKING_ITEM y ajustar trip_pool_segment_usage):
--   DROP TABLE "booking_item_infants", "booking_items", "bookings", "idempotency_keys";
--   DROP FUNCTION bookings_guard(), booking_items_guard(), booking_item_infants_guard();
--   DROP TYPE "infant_relationship", "travel_authorization_kind", "companion_relationship", "booking_item_status",
--             "booking_status";
--   ALTER TABLE "tenant_settings" DROP CONSTRAINT "tenant_settings_booking",
--     DROP COLUMN "infant_fare_amount", DROP COLUMN "passenger_required_fields";
--   REVOKE UPDATE ("booking_hold_minutes") ON "tenant_settings" FROM yebo_app;
--   -- Permisos: quitarlos de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261125010000_fase8_2_bookings';
-- CreateEnum
CREATE TYPE "booking_status" AS ENUM ('HOLD', 'CONFIRMED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "booking_item_status" AS ENUM ('HELD', 'CONFIRMED', 'CANCELLED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "companion_relationship" AS ENUM ('FATHER', 'MOTHER', 'GUARDIAN', 'RELATIVE', 'OTHER', 'NONE');

-- CreateEnum
CREATE TYPE "travel_authorization_kind" AS ENUM ('NOTARIAL', 'JUDICIAL');

-- CreateEnum
CREATE TYPE "infant_relationship" AS ENUM ('FATHER', 'MOTHER', 'GUARDIAN', 'RELATIVE', 'OTHER');

-- AlterTable
ALTER TABLE "tenant_settings" ADD COLUMN     "infant_fare_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
ADD COLUMN     "passenger_required_fields" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "request_hash" BYTEA NOT NULL,
    "resource_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bookings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "channel_id" UUID NOT NULL,
    "status" "booking_status" NOT NULL DEFAULT 'HOLD',
    "hold_expires_at" TIMESTAMPTZ(6),
    "currency" TEXT NOT NULL DEFAULT 'PEN',
    "total_amount" DECIMAL(14,2) NOT NULL,
    "created_by_kind" "membership_change_actor" NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expired_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by_kind" "membership_change_actor",
    "cancelled_by_id" UUID,
    "cancel_reason" TEXT,

    CONSTRAINT "bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "booking_id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "origin_seq" INTEGER NOT NULL,
    "destination_seq" INTEGER NOT NULL,
    "customer_id" UUID NOT NULL,
    "given_names" TEXT NOT NULL,
    "last_names" TEXT NOT NULL,
    "doc_type" "customer_doc_type" NOT NULL,
    "doc_number_ciphertext" BYTEA NOT NULL,
    "key_version" SMALLINT NOT NULL,
    "nationality" TEXT NOT NULL,
    "sex" "customer_sex" NOT NULL,
    "birth_date" DATE,
    "age" INTEGER NOT NULL,
    "resource_code" TEXT,
    "zone_code" TEXT,
    "price_class_code" TEXT NOT NULL,
    "fare_id" UUID NOT NULL,
    "fare_amount" DECIMAL(14,2) NOT NULL,
    "infant_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "amount" DECIMAL(14,2) NOT NULL,
    "companion_relationship" "companion_relationship",
    "companion_name" TEXT,
    "authorization_kind" "travel_authorization_kind",
    "authorization_number" TEXT,
    "authorization_issuer" TEXT,
    "authorization_date" DATE,
    "care_ciphertext" BYTEA,
    "care_consent_id" UUID,
    "status" "booking_item_status" NOT NULL DEFAULT 'HELD',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "booking_item_infants" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "booking_item_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "given_names" TEXT NOT NULL,
    "last_names" TEXT NOT NULL,
    "doc_type" "customer_doc_type" NOT NULL,
    "doc_number_ciphertext" BYTEA NOT NULL,
    "key_version" SMALLINT NOT NULL,
    "nationality" TEXT NOT NULL,
    "sex" "customer_sex" NOT NULL,
    "birth_date" DATE,
    "age" INTEGER NOT NULL,
    "relationship" "infant_relationship" NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "booking_item_infants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_tenant_id_scope_key_key" ON "idempotency_keys"("tenant_id", "scope", "key");

-- CreateIndex
CREATE INDEX "bookings_tenant_id_channel_id_idx" ON "bookings"("tenant_id", "channel_id");

-- CreateIndex
CREATE INDEX "bookings_tenant_id_status_hold_expires_at_idx" ON "bookings"("tenant_id", "status", "hold_expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_tenant_id_id_key" ON "bookings"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "bookings_tenant_id_code_key" ON "bookings"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "booking_items_tenant_id_booking_id_idx" ON "booking_items"("tenant_id", "booking_id");

-- CreateIndex
CREATE INDEX "booking_items_tenant_id_trip_id_idx" ON "booking_items"("tenant_id", "trip_id");

-- CreateIndex
CREATE INDEX "booking_items_tenant_id_customer_id_idx" ON "booking_items"("tenant_id", "customer_id");

-- CreateIndex
CREATE INDEX "booking_items_tenant_id_fare_id_idx" ON "booking_items"("tenant_id", "fare_id");

-- CreateIndex
CREATE INDEX "booking_items_tenant_id_care_consent_id_idx" ON "booking_items"("tenant_id", "care_consent_id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_items_tenant_id_id_key" ON "booking_items"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "booking_item_infants_tenant_id_customer_id_idx" ON "booking_item_infants"("tenant_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_item_infants_tenant_id_id_key" ON "booking_item_infants"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "booking_item_infants_tenant_id_booking_item_id_key" ON "booking_item_infants"("tenant_id", "booking_item_id");

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_tenant_id_channel_id_fkey" FOREIGN KEY ("tenant_id", "channel_id") REFERENCES "sales_channels"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "booking_items" ADD CONSTRAINT "booking_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "booking_items" ADD CONSTRAINT "booking_items_tenant_id_booking_id_fkey" FOREIGN KEY ("tenant_id", "booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "booking_items" ADD CONSTRAINT "booking_items_tenant_id_trip_id_fkey" FOREIGN KEY ("tenant_id", "trip_id") REFERENCES "trips"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "booking_items" ADD CONSTRAINT "booking_items_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "booking_items" ADD CONSTRAINT "booking_items_tenant_id_fare_id_fkey" FOREIGN KEY ("tenant_id", "fare_id") REFERENCES "fares"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "booking_items" ADD CONSTRAINT "booking_items_tenant_id_care_consent_id_fkey" FOREIGN KEY ("tenant_id", "care_consent_id") REFERENCES "consent_records"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "booking_item_infants" ADD CONSTRAINT "booking_item_infants_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "booking_item_infants" ADD CONSTRAINT "booking_item_infants_tenant_id_booking_item_id_fkey" FOREIGN KEY ("tenant_id", "booking_item_id") REFERENCES "booking_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "booking_item_infants" ADD CONSTRAINT "booking_item_infants_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;



-- ============================================================================
-- Reglas
-- ============================================================================
ALTER TABLE "tenant_settings"
  ADD CONSTRAINT "tenant_settings_booking" CHECK (
    "booking_hold_minutes" BETWEEN 5 AND 60
    AND "infant_fare_amount" >= 0
    AND "passenger_required_fields" IS NOT NULL
    AND "passenger_required_fields" <@ ARRAY['birthDate', 'phone', 'emergencyPhone', 'email']::text[]);

ALTER TABLE "idempotency_keys"
  ADD CONSTRAINT "idempotency_keys_key" CHECK ("key" ~ '^[A-Za-z0-9_-]{8,100}$'),
  ADD CONSTRAINT "idempotency_keys_scope" CHECK ("scope" ~ '^[a-z][a-z0-9_.]{1,59}$'),
  ADD CONSTRAINT "idempotency_keys_hash" CHECK (octet_length("request_hash") = 32);

ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_code" CHECK ("code" ~ '^[2-9A-HJ-NP-Z]{8}$'),
  ADD CONSTRAINT "bookings_currency" CHECK ("currency" = 'PEN'),
  ADD CONSTRAINT "bookings_total" CHECK ("total_amount" >= 0),
  ADD CONSTRAINT "bookings_hold" CHECK ("status" <> 'HOLD' OR "hold_expires_at" IS NOT NULL),
  ADD CONSTRAINT "bookings_expired" CHECK (("status" = 'EXPIRED') = ("expired_at" IS NOT NULL)),
  ADD CONSTRAINT "bookings_cancelled" CHECK (
    ("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL)
    AND num_nulls("cancelled_at", "cancelled_by_kind", "cancelled_by_id", "cancel_reason") IN (0, 4)
    AND ("cancel_reason" IS NULL OR char_length(btrim("cancel_reason")) BETWEEN 3 AND 300));

ALTER TABLE "booking_items"
  ADD CONSTRAINT "booking_items_range" CHECK ("origin_seq" >= 0 AND "origin_seq" < "destination_seq"),
  ADD CONSTRAINT "booking_items_names" CHECK (
    "given_names" = btrim("given_names") AND char_length("given_names") BETWEEN 1 AND 80
    AND "last_names" = btrim("last_names") AND char_length("last_names") BETWEEN 1 AND 80),
  ADD CONSTRAINT "booking_items_nationality" CHECK ("nationality" ~ '^[A-Z]{2}$'),
  -- Texto cifrado: IV (12) ‖ etiqueta (16) ‖ al menos 1 byte.
  ADD CONSTRAINT "booking_items_doc_number" CHECK (octet_length("doc_number_ciphertext") > 28 AND "key_version" >= 1),
  ADD CONSTRAINT "booking_items_age" CHECK ("age" BETWEEN 0 AND 120),
  ADD CONSTRAINT "booking_items_place" CHECK (num_nonnulls("resource_code", "zone_code") = 1),
  ADD CONSTRAINT "booking_items_amounts" CHECK (
    "fare_amount" >= 0 AND "infant_amount" >= 0 AND "amount" = "fare_amount" + "infant_amount"),
  -- Menor de edad (F8-Q13): con quién viaja; sin su padre ni su madre, la autorización de viaje completa.
  ADD CONSTRAINT "booking_items_minor" CHECK (
    ("age" < 18) = ("companion_relationship" IS NOT NULL)
    AND ("companion_name" IS NULL) = ("companion_relationship" IS NULL OR "companion_relationship" = 'NONE')
    AND ("companion_name" IS NULL OR char_length(btrim("companion_name")) BETWEEN 1 AND 160)
    AND num_nulls("authorization_kind", "authorization_number", "authorization_issuer", "authorization_date") IN (0, 4)
    AND ("authorization_kind" IS NULL)
        = ("companion_relationship" IS NULL OR "companion_relationship" IN ('FATHER', 'MOTHER'))),
  -- Gestante (F8-Q12): cifrado, con su consentimiento, y solo de una pasajera.
  ADD CONSTRAINT "booking_items_care" CHECK (
    ("care_ciphertext" IS NULL) = ("care_consent_id" IS NULL)
    AND ("care_ciphertext" IS NULL OR (octet_length("care_ciphertext") > 28 AND "sex" = 'FEMALE')));

ALTER TABLE "booking_item_infants"
  ADD CONSTRAINT "booking_item_infants_names" CHECK (
    "given_names" = btrim("given_names") AND char_length("given_names") BETWEEN 1 AND 80
    AND "last_names" = btrim("last_names") AND char_length("last_names") BETWEEN 1 AND 80),
  ADD CONSTRAINT "booking_item_infants_nationality" CHECK ("nationality" ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT "booking_item_infants_doc_number" CHECK (
    octet_length("doc_number_ciphertext") > 28 AND "key_version" >= 1),
  ADD CONSTRAINT "booking_item_infants_age" CHECK ("age" BETWEEN 0 AND 4);

-- Reserva: solo cambia de estado por las transiciones permitidas; lo demás queda como se creó. No se borra.
CREATE FUNCTION bookings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una reserva no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (OLD.status, NEW.status) NOT IN (('HOLD', 'EXPIRED'), ('HOLD', 'CANCELLED'), ('HOLD', 'CONFIRMED'),
                                      ('CONFIRMED', 'CANCELLED')) THEN
    RAISE EXCEPTION 'Transición de reserva no permitida: % → %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'bookings_transition';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.code, NEW.channel_id, NEW.hold_expires_at, NEW.currency, NEW.total_amount,
      NEW.created_by_kind, NEW.created_by_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.code, OLD.channel_id, OLD.hold_expires_at, OLD.currency, OLD.total_amount,
      OLD.created_by_kind, OLD.created_by_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Una reserva solo cambia de estado' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bookings_guard BEFORE UPDATE OR DELETE ON "bookings"
  FOR EACH ROW EXECUTE FUNCTION bookings_guard();

-- Pasajero: al registrarse, la marca de gestante exige un consentimiento VIGENTE del mismo cliente para la atención
-- durante el viaje. Después solo cambia su estado. No se borra.
CREATE FUNCTION booking_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un pasajero de una reserva no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'HELD' THEN
      RAISE EXCEPTION 'Un pasajero nace retenido' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW.care_consent_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM consent_records c
          WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.care_consent_id AND c.customer_id = NEW.customer_id
            AND c.purpose_code = 'TRAVEL_HEALTH_CARE' AND c.revoked_at IS NULL AND c.written_acceptance) THEN
      RAISE EXCEPTION 'La marca de gestante exige su consentimiento escrito vigente'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_items_care_consent';
    END IF;
    RETURN NEW;
  END IF;
  IF (OLD.status, NEW.status) NOT IN (('HELD', 'EXPIRED'), ('HELD', 'CANCELLED'), ('HELD', 'CONFIRMED'),
                                      ('CONFIRMED', 'CANCELLED')) THEN
    RAISE EXCEPTION 'Transición de pasajero no permitida: % → %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_items_transition';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER booking_items_guard BEFORE INSERT OR UPDATE OR DELETE ON "booking_items"
  FOR EACH ROW EXECUTE FUNCTION booking_items_guard();

-- Infante en brazos: solo con un adulto (18 años o más) retenido; no cambia ni se borra.
CREATE FUNCTION booking_item_infants_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'El registro de un infante no cambia ni se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM booking_items i
                  WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.booking_item_id AND i.age >= 18
                    AND i.status = 'HELD') THEN
    RAISE EXCEPTION 'Un infante en brazos viaja con un adulto'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_item_infants_adult';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER booking_item_infants_guard BEFORE INSERT OR UPDATE OR DELETE ON "booking_item_infants"
  FOR EACH ROW EXECUTE FUNCTION booking_item_infants_guard();

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "idempotency_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "idempotency_keys" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "idempotency_keys"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE "bookings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "bookings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "bookings"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE "booking_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "booking_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "booking_items"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE "booking_item_infants" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "booking_item_infants" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "booking_item_infants"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034). yebo_backoffice no ve reservas (datos de pasajeros: minimización).
-- ============================================================================
GRANT SELECT, INSERT ON "idempotency_keys" TO yebo_app;
GRANT SELECT, INSERT ON "bookings" TO yebo_app;
GRANT UPDATE ("status", "expired_at", "cancelled_at", "cancelled_by_kind", "cancelled_by_id", "cancel_reason",
              "updated_at")
  ON "bookings" TO yebo_app;
GRANT SELECT, INSERT ON "booking_items" TO yebo_app;
GRANT UPDATE ("status") ON "booking_items" TO yebo_app;
GRANT SELECT, INSERT ON "booking_item_infants" TO yebo_app;
GRANT UPDATE ("booking_hold_minutes", "passenger_required_fields", "infant_fare_amount") ON "tenant_settings" TO yebo_app;

-- ============================================================================
-- Permisos bookings.manage y bookings.configure (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'bookings.manage', 'PASSENGERS',
   'Reservar pasajes (retener lugares), ver las reservas y anular sus retenciones', false, now()),
  (gen_random_uuid(), 'bookings.configure', 'PASSENGERS',
   'Configurar la venta de pasajes: tiempo de retención, datos exigidos y cobro del infante', false, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET "permission_codes" = "permission_codes" || ARRAY['bookings.manage', 'bookings.configure']::text[],
       "updated_at" = now()
 WHERE "code" = 'ADMIN' AND NOT ('bookings.manage' = ANY ("permission_codes"));

-- Roles ya creados desde la plantilla Administrador (tenant a tenant por el RLS forzado).
DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM "tenants" LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO "role_permissions" ("tenant_id", "role_id", "permission_id")
      SELECT r.tenant_id, r.id, p.id
        FROM "roles" r JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
        CROSS JOIN "permissions" p
       WHERE p.code IN ('bookings.manage', 'bookings.configure')
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
