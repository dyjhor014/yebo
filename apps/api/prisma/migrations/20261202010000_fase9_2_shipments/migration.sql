-- Fase 9.2 · Recepción de encomiendas (data-dictionary §9; shipments.md §1; ADR-017; plan de la Fase 9: F9-Q4 a F9-Q9,
-- F9-Q13 y F9-Q15).
--   shipments: el envío recibido, de una sucursal a otra, con su total congelado, la declaración del remitente y la regla
--     del PIN vigente al recibir. shipment_parties: remitente y destinatario (documento y teléfono CIFRADOS, índice ciego
--     del documento). shipment_packages: los bultos, numerados. shipment_quotes: la cotización congelada.
--   shipment_delivery_secrets: PIN (Argon2id sobre HMAC con pepper, fuera de la base). yebo_app NO puede leer pin_hash
--     todavía: lo hará la entrega (9.4).
--   Al cerrar la transacción (triggers diferidos): remitente y destinatario, todos los bultos, la cotización con el mismo
--     total, un PIN activo si y solo si la regla lo exige y, con pago en origen, su línea de venta.
--   En esta etapa nada de esto cambia ni se borra (trigger); los estados cambiarán con los traslados y la entrega.
--   sale_lines: concepto PARCEL_FREIGHT con su envío, por el total. personal_data_access_logs: también de un remitente o
--     destinatario. tenant_settings: pago en destino; intentos del PIN entre 3 y 10.
--   Permisos shipments.receive, shipments.read y shipments.configure (plantilla Administrador).
--
-- Reversión (como yebo_owner; se pierden las encomiendas, sus ventas y sus accesos registrados; antes, desactivar
--   FORCE RLS o ir tenant a tenant):
--   ALTER TABLE "personal_data_access_logs" DISABLE TRIGGER USER;
--   DELETE FROM "personal_data_access_logs" WHERE shipment_party_id IS NOT NULL;
--   ALTER TABLE "personal_data_access_logs" ENABLE TRIGGER USER, DROP CONSTRAINT "personal_data_access_logs_subject",
--     DROP COLUMN "shipment_party_id", ALTER COLUMN "customer_id" SET NOT NULL;
--   -- Borrar las líneas PARCEL_FREIGHT con sus ventas, pagos y aplicaciones (con sus triggers desactivados).
--   ALTER TABLE "sale_lines" DROP CONSTRAINT "sale_lines_origin", DROP COLUMN "shipment_id";
--   ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_origin" CHECK (num_nonnulls("booking_item_id") = 1
--     AND ("concept" = 'PASSENGER_FARE') = ("booking_item_id" IS NOT NULL));
--   -- sale_lines_guard() y sale_lines_insert_guard(): volver a las de la 20261128020000_fase8_4_changes.
--   DROP TABLE "shipment_delivery_secrets", "shipment_quotes", "shipment_packages", "shipment_parties", "shipments";
--   DROP FUNCTION shipment_records_fixed(), shipment_complete_check();
--   DROP TYPE "shipment_status", "shipment_payment_mode", "shipment_party_role", "party_doc_type", "delivery_secret_status";
--   ALTER TABLE "tenant_settings" DROP CONSTRAINT "tenant_settings_pin_attempts", DROP COLUMN "allow_pay_at_destination";
--   REVOKE UPDATE ("require_delivery_pin", "delivery_pin_max_attempts") ON "tenant_settings" FROM yebo_app;
--   -- El valor PARCEL_FREIGHT queda en el enum (PostgreSQL no lo quita); sin uso, no estorba.
--   -- Permisos: quitarlos de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261202010000_fase9_2_shipments';

-- CreateEnum
CREATE TYPE "shipment_status" AS ENUM ('RECEIVED', 'IN_WAREHOUSE', 'IN_TRANSIT', 'ARRIVED', 'READY_FOR_PICKUP', 'OUT_FOR_DELIVERY', 'DELIVERED', 'RETURNED', 'CANCELLED', 'INCIDENT');

-- CreateEnum
CREATE TYPE "shipment_payment_mode" AS ENUM ('ORIGIN', 'DESTINATION');

-- CreateEnum
CREATE TYPE "shipment_party_role" AS ENUM ('SENDER', 'RECIPIENT');

-- CreateEnum
CREATE TYPE "party_doc_type" AS ENUM ('DNI', 'CE', 'PASSPORT', 'CPP', 'RUC');

-- CreateEnum
CREATE TYPE "delivery_secret_status" AS ENUM ('ACTIVE', 'LOCKED', 'REPLACED', 'CONSUMED');

-- AlterEnum
ALTER TYPE "sale_line_concept" ADD VALUE 'PARCEL_FREIGHT';

-- AlterTable
ALTER TABLE "tenant_settings" ADD COLUMN     "allow_pay_at_destination" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "personal_data_access_logs" ADD COLUMN     "shipment_party_id" UUID,
ALTER COLUMN "customer_id" DROP NOT NULL;

-- AlterTable
ALTER TABLE "sale_lines" ADD COLUMN     "shipment_id" UUID;

-- CreateTable
CREATE TABLE "shipments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "channel_id" UUID NOT NULL,
    "origin_branch_id" UUID NOT NULL,
    "destination_branch_id" UUID NOT NULL,
    "status" "shipment_status" NOT NULL DEFAULT 'RECEIVED',
    "payment_mode" "shipment_payment_mode" NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PEN',
    "total" DECIMAL(14,2) NOT NULL,
    "package_count" SMALLINT NOT NULL,
    "description" TEXT NOT NULL,
    "observations" TEXT,
    "declared_value" DECIMAL(14,2),
    "declaration_version" TEXT NOT NULL,
    "require_pin_snapshot" BOOLEAN NOT NULL,
    "created_by_kind" "membership_change_actor" NOT NULL,
    "created_by_id" UUID NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_parties" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "role" "shipment_party_role" NOT NULL,
    "doc_type" "party_doc_type" NOT NULL,
    "doc_number_ciphertext" BYTEA NOT NULL,
    "doc_number_bidx" BYTEA NOT NULL,
    "given_names" TEXT NOT NULL,
    "last_names" TEXT,
    "phone_ciphertext" BYTEA NOT NULL,
    "key_version" SMALLINT NOT NULL,

    CONSTRAINT "shipment_parties_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_packages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "seq" SMALLINT NOT NULL,
    "description" TEXT,
    "weight_kg" DECIMAL(9,3) NOT NULL,
    "length_cm" SMALLINT,
    "width_cm" SMALLINT,
    "height_cm" SMALLINT,
    "goods_category_id" UUID,

    CONSTRAINT "shipment_packages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_quotes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "rate_table_version_id" UUID NOT NULL,
    "inputs" JSONB NOT NULL,
    "breakdown" JSONB NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PEN',
    "computed_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "shipment_quotes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_delivery_secrets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "pin_hash" TEXT NOT NULL,
    "pepper_version" SMALLINT NOT NULL,
    "status" "delivery_secret_status" NOT NULL DEFAULT 'ACTIVE',
    "failed_attempts" SMALLINT NOT NULL DEFAULT 0,
    "locked_at" TIMESTAMPTZ(6),
    "set_by_kind" "membership_change_actor" NOT NULL,
    "set_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_delivery_secrets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "shipments_tenant_id_channel_id_idx" ON "shipments"("tenant_id", "channel_id");

-- CreateIndex
CREATE INDEX "shipments_tenant_id_origin_branch_id_received_at_idx" ON "shipments"("tenant_id", "origin_branch_id", "received_at");

-- CreateIndex
CREATE INDEX "shipments_tenant_id_destination_branch_id_received_at_idx" ON "shipments"("tenant_id", "destination_branch_id", "received_at");

-- CreateIndex
CREATE INDEX "shipments_tenant_id_received_at_idx" ON "shipments"("tenant_id", "received_at");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_tenant_id_id_key" ON "shipments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_tenant_id_code_key" ON "shipments"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "shipment_parties_tenant_id_doc_type_doc_number_bidx_idx" ON "shipment_parties"("tenant_id", "doc_type", "doc_number_bidx");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_parties_tenant_id_id_key" ON "shipment_parties"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_parties_tenant_id_shipment_id_role_key" ON "shipment_parties"("tenant_id", "shipment_id", "role");

-- CreateIndex
CREATE INDEX "shipment_packages_tenant_id_goods_category_id_idx" ON "shipment_packages"("tenant_id", "goods_category_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_packages_tenant_id_id_key" ON "shipment_packages"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_packages_tenant_id_shipment_id_seq_key" ON "shipment_packages"("tenant_id", "shipment_id", "seq");

-- CreateIndex
CREATE INDEX "shipment_quotes_tenant_id_rate_table_version_id_idx" ON "shipment_quotes"("tenant_id", "rate_table_version_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_quotes_tenant_id_shipment_id_key" ON "shipment_quotes"("tenant_id", "shipment_id");

-- CreateIndex
CREATE INDEX "shipment_delivery_secrets_tenant_id_shipment_id_idx" ON "shipment_delivery_secrets"("tenant_id", "shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_delivery_secrets_tenant_id_id_key" ON "shipment_delivery_secrets"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "personal_data_access_logs_tenant_id_shipment_party_id_acces_idx" ON "personal_data_access_logs"("tenant_id", "shipment_party_id", "accessed_at");

-- CreateIndex
CREATE INDEX "sale_lines_tenant_id_shipment_id_idx" ON "sale_lines"("tenant_id", "shipment_id");

-- AddForeignKey
ALTER TABLE "personal_data_access_logs" ADD CONSTRAINT "personal_data_access_logs_tenant_id_shipment_party_id_fkey" FOREIGN KEY ("tenant_id", "shipment_party_id") REFERENCES "shipment_parties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_tenant_id_channel_id_fkey" FOREIGN KEY ("tenant_id", "channel_id") REFERENCES "sales_channels"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_tenant_id_origin_branch_id_fkey" FOREIGN KEY ("tenant_id", "origin_branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_tenant_id_destination_branch_id_fkey" FOREIGN KEY ("tenant_id", "destination_branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_parties" ADD CONSTRAINT "shipment_parties_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_parties" ADD CONSTRAINT "shipment_parties_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_packages" ADD CONSTRAINT "shipment_packages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_packages" ADD CONSTRAINT "shipment_packages_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_packages" ADD CONSTRAINT "shipment_packages_tenant_id_goods_category_id_fkey" FOREIGN KEY ("tenant_id", "goods_category_id") REFERENCES "goods_categories"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_quotes" ADD CONSTRAINT "shipment_quotes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_quotes" ADD CONSTRAINT "shipment_quotes_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_quotes" ADD CONSTRAINT "shipment_quotes_tenant_id_rate_table_version_id_fkey" FOREIGN KEY ("tenant_id", "rate_table_version_id") REFERENCES "rate_table_versions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_delivery_secrets" ADD CONSTRAINT "shipment_delivery_secrets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_delivery_secrets" ADD CONSTRAINT "shipment_delivery_secrets_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ============================================================================
-- Reglas de cada fila
-- ============================================================================
ALTER TABLE "tenant_settings"
  ADD CONSTRAINT "tenant_settings_pin_attempts" CHECK ("delivery_pin_max_attempts" BETWEEN 3 AND 10);

ALTER TABLE "personal_data_access_logs"
  ADD CONSTRAINT "personal_data_access_logs_subject" CHECK (num_nonnulls("customer_id", "shipment_party_id") = 1);

ALTER TABLE "shipments"
  ADD CONSTRAINT "shipments_code" CHECK ("code" ~ '^[2-9A-HJ-NP-Z]{10}$'),
  ADD CONSTRAINT "shipments_branches" CHECK ("origin_branch_id" <> "destination_branch_id"),
  ADD CONSTRAINT "shipments_amounts" CHECK (
    "currency" = 'PEN' AND "total" > 0 AND ("declared_value" IS NULL OR "declared_value" > 0)),
  ADD CONSTRAINT "shipments_packages" CHECK ("package_count" BETWEEN 1 AND 100),
  ADD CONSTRAINT "shipments_texts" CHECK (
    char_length(btrim("description")) BETWEEN 3 AND 300
    AND ("observations" IS NULL OR char_length(btrim("observations")) BETWEEN 1 AND 500)
    AND char_length(btrim("declaration_version")) BETWEEN 1 AND 40);

ALTER TABLE "shipment_parties"
  ADD CONSTRAINT "shipment_parties_names" CHECK (
    char_length(btrim("given_names")) BETWEEN 1 AND 80
    AND ("doc_type" = 'RUC') = ("last_names" IS NULL)
    AND ("last_names" IS NULL OR char_length(btrim("last_names")) BETWEEN 1 AND 80)),
  -- IV (12) + etiqueta (16) + al menos un byte; índice HMAC-SHA256.
  ADD CONSTRAINT "shipment_parties_crypto" CHECK (
    octet_length("doc_number_ciphertext") > 28 AND octet_length("phone_ciphertext") > 28
    AND octet_length("doc_number_bidx") = 32 AND "key_version" >= 1);

ALTER TABLE "shipment_packages"
  ADD CONSTRAINT "shipment_packages_seq" CHECK ("seq" BETWEEN 1 AND 100),
  ADD CONSTRAINT "shipment_packages_weight" CHECK ("weight_kg" > 0),
  ADD CONSTRAINT "shipment_packages_size" CHECK (
    num_nonnulls("length_cm", "width_cm", "height_cm") IN (0, 3)
    AND ("length_cm" IS NULL OR ("length_cm" BETWEEN 1 AND 1000 AND "width_cm" BETWEEN 1 AND 1000
                                 AND "height_cm" BETWEEN 1 AND 1000))),
  ADD CONSTRAINT "shipment_packages_description" CHECK (
    "description" IS NULL OR char_length(btrim("description")) BETWEEN 1 AND 200);

ALTER TABLE "shipment_quotes"
  ADD CONSTRAINT "shipment_quotes_total" CHECK ("currency" = 'PEN' AND "total" > 0),
  ADD CONSTRAINT "shipment_quotes_json" CHECK (
    jsonb_typeof("inputs") = 'object' AND jsonb_typeof("breakdown") = 'object');

ALTER TABLE "shipment_delivery_secrets"
  ADD CONSTRAINT "shipment_secrets_hash" CHECK ("pin_hash" LIKE '$argon2id$v=19$%' AND "pepper_version" >= 1),
  ADD CONSTRAINT "shipment_secrets_attempts" CHECK ("failed_attempts" >= 0),
  ADD CONSTRAINT "shipment_secrets_locked" CHECK ("status" <> 'LOCKED' OR "locked_at" IS NOT NULL);
CREATE UNIQUE INDEX "shipment_secrets_one_current" ON "shipment_delivery_secrets"("tenant_id", "shipment_id")
  WHERE "status" IN ('ACTIVE', 'LOCKED');

-- Un solo origen por línea: el pasajero de una reserva o un envío (el concepto es uno de los dos).
ALTER TABLE "sale_lines" DROP CONSTRAINT "sale_lines_origin";
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_origin" CHECK (
  num_nonnulls("booking_item_id", "shipment_id") = 1
  AND ("concept" = 'PASSENGER_FARE') = ("booking_item_id" IS NOT NULL));
CREATE UNIQUE INDEX "sale_lines_one_active_per_shipment" ON "sale_lines"("tenant_id", "shipment_id")
  WHERE "status" = 'ACTIVE' AND "shipment_id" IS NOT NULL;

-- Línea: como en la 8.4; su envío tampoco cambia.
CREATE OR REPLACE FUNCTION sale_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una línea de venta no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.sale_id, NEW.concept, NEW.description, NEW.quantity, NEW.unit_price, NEW.discount,
      NEW.discount_reason, NEW.line_total, NEW.booking_item_id, NEW.created_at, NEW.replaces_line_id, NEW.shipment_id)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.sale_id, OLD.concept, OLD.description, OLD.quantity, OLD.unit_price, OLD.discount,
      OLD.discount_reason, OLD.line_total, OLD.booking_item_id, OLD.created_at, OLD.replaces_line_id, OLD.shipment_id)
     OR (NEW.status <> OLD.status AND NOT (OLD.status = 'ACTIVE' AND NEW.status = 'CANCELLED')) THEN
    RAISE EXCEPTION 'Una línea de venta solo se anula' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Como en la 8.4 y, además, la línea de un envío es por su total, sin descuento.
CREATE OR REPLACE FUNCTION sale_lines_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.replaces_line_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM sale_lines l
        WHERE l.tenant_id = NEW.tenant_id AND l.id = NEW.replaces_line_id AND l.sale_id = NEW.sale_id
          AND l.status = 'CANCELLED' AND l.concept = NEW.concept AND l.quantity = NEW.quantity
          AND l.unit_price = NEW.unit_price AND l.discount = NEW.discount
          AND l.discount_reason IS NOT DISTINCT FROM NEW.discount_reason AND l.line_total = NEW.line_total) THEN
    RAISE EXCEPTION 'La línea de un cambio conserva el importe de la que reemplaza, ya anulada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_lines_replacement';
  END IF;
  IF NEW.shipment_id IS NOT NULL AND (NEW.discount <> 0 OR NOT EXISTS (
       SELECT 1 FROM shipments s
        WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.shipment_id AND s.total = NEW.line_total)) THEN
    RAISE EXCEPTION 'La línea de un envío es por su total'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_lines_shipment_total';
  END IF;
  RETURN NEW;
END $$;

-- Lo recibido no cambia ni se borra (los estados llegan con la 9.3 y la 9.4).
CREATE FUNCTION shipment_records_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Lo registrado al recibir una encomienda no cambia ni se borra (%)', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER shipments_fixed BEFORE UPDATE OR DELETE ON "shipments"
  FOR EACH ROW EXECUTE FUNCTION shipment_records_fixed();
CREATE TRIGGER shipment_parties_fixed BEFORE UPDATE OR DELETE ON "shipment_parties"
  FOR EACH ROW EXECUTE FUNCTION shipment_records_fixed();
CREATE TRIGGER shipment_packages_fixed BEFORE UPDATE OR DELETE ON "shipment_packages"
  FOR EACH ROW EXECUTE FUNCTION shipment_records_fixed();
CREATE TRIGGER shipment_quotes_fixed BEFORE UPDATE OR DELETE ON "shipment_quotes"
  FOR EACH ROW EXECUTE FUNCTION shipment_records_fixed();
CREATE TRIGGER shipment_secrets_fixed BEFORE UPDATE OR DELETE ON "shipment_delivery_secrets"
  FOR EACH ROW EXECUTE FUNCTION shipment_records_fixed();

-- Al cerrar la transacción, el envío está completo y nadie le agrega nada después.
CREATE FUNCTION shipment_complete_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  sid uuid;
  s shipments%ROWTYPE;
  n int;
BEGIN
  IF TG_TABLE_NAME = 'shipments' THEN sid := NEW.id; ELSE sid := NEW.shipment_id; END IF;
  SELECT * INTO s FROM shipments WHERE tenant_id = NEW.tenant_id AND id = sid;
  SELECT count(*) INTO n FROM shipment_parties WHERE tenant_id = s.tenant_id AND shipment_id = sid;
  IF n <> 2 THEN
    RAISE EXCEPTION 'Un envío tiene remitente y destinatario'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipments_parties';
  END IF;
  SELECT count(*) INTO n FROM shipment_packages WHERE tenant_id = s.tenant_id AND shipment_id = sid;
  IF n <> s.package_count OR NOT EXISTS (
       SELECT 1 FROM shipment_packages WHERE tenant_id = s.tenant_id AND shipment_id = sid AND seq = s.package_count) THEN
    RAISE EXCEPTION 'Un envío tiene todos sus bultos, numerados'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipments_all_packages';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM shipment_quotes q
                  WHERE q.tenant_id = s.tenant_id AND q.shipment_id = sid AND q.total = s.total) THEN
    RAISE EXCEPTION 'Un envío tiene su cotización, con el mismo total'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipments_quote';
  END IF;
  SELECT count(*) INTO n FROM shipment_delivery_secrets k
   WHERE k.tenant_id = s.tenant_id AND k.shipment_id = sid AND k.status IN ('ACTIVE', 'LOCKED');
  IF n <> s.require_pin_snapshot::int THEN
    RAISE EXCEPTION 'Un envío tiene clave de entrega si, y solo si, su regla la exige'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipments_pin';
  END IF;
  IF TG_TABLE_NAME = 'shipments' AND (s.payment_mode = 'ORIGIN') <> EXISTS (
       SELECT 1 FROM sale_lines l
        WHERE l.tenant_id = s.tenant_id AND l.shipment_id = sid AND l.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'Se cobra al recibir si, y solo si, el pago es en origen'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipments_payment';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER shipments_complete AFTER INSERT ON "shipments"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shipment_complete_check();
CREATE CONSTRAINT TRIGGER shipment_parties_complete AFTER INSERT ON "shipment_parties"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shipment_complete_check();
CREATE CONSTRAINT TRIGGER shipment_packages_complete AFTER INSERT ON "shipment_packages"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shipment_complete_check();
CREATE CONSTRAINT TRIGGER shipment_secrets_complete AFTER INSERT ON "shipment_delivery_secrets"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shipment_complete_check();

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "shipments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipments"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "shipment_parties" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipment_parties" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipment_parties"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "shipment_packages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipment_packages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipment_packages"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "shipment_quotes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipment_quotes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipment_quotes"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "shipment_delivery_secrets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipment_delivery_secrets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipment_delivery_secrets"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034)
-- ============================================================================
GRANT SELECT, INSERT ON "shipments", "shipment_parties", "shipment_packages", "shipment_quotes" TO yebo_app;
-- El hash del PIN se escribe; leerlo llega con la entrega (9.4).
GRANT INSERT ON "shipment_delivery_secrets" TO yebo_app;
GRANT SELECT ("id", "tenant_id", "shipment_id", "status") ON "shipment_delivery_secrets" TO yebo_app;
GRANT UPDATE ("require_delivery_pin", "delivery_pin_max_attempts", "allow_pay_at_destination")
  ON "tenant_settings" TO yebo_app;

-- ============================================================================
-- Permisos shipments.receive, shipments.read y shipments.configure (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'shipments.receive', 'PARCELS',
   'Cotizar y recibir encomiendas, con su cobro y su clave de entrega', false, now()),
  (gen_random_uuid(), 'shipments.read', 'PARCELS', 'Buscar y ver las encomiendas', false, now()),
  (gen_random_uuid(), 'shipments.configure', 'PARCELS',
   'Configurar la clave de entrega y el pago en destino de las encomiendas', true, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET
  "permission_codes" = "permission_codes"
    || ARRAY(SELECT c FROM unnest(ARRAY['shipments.receive', 'shipments.read', 'shipments.configure']) c
              WHERE NOT (c = ANY ("permission_codes"))),
  "updated_at" = now()
 WHERE "code" = 'ADMIN';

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
       WHERE p.code IN ('shipments.receive', 'shipments.read', 'shipments.configure')
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
