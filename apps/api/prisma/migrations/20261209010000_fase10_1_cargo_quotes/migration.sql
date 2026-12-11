-- Fase 10.1 · Pedidos de carga y cotización (main-flows F6; data-dictionary §10; plan de la Fase 10: F10-Q1 a F10-Q5,
-- F10-Q8 y F10-Q9).
--   Tarifario: un tarifario es de encomiendas (PARCEL) o de carga (CARGO). Forma de cobro nueva LINEAR (metro lineal,
--     solo en los de carga), con su precio por regla (price_per_linear_m) y su paso (linear_step).
--   cargo_orders: el pedido, de una sucursal a otra, con su estado (F6). cargo_order_parties: remitente y consignatario
--     (documento y teléfono CIFRADOS, índice ciego del documento), como shipment_parties. cargo_items: los renglones
--     (carga general, sobredimensionada, maquinaria o un vehículo con su placa), con su cantidad, peso y medidas por
--     unidad. cargo_quotes: las versiones de la cotización con su cálculo congelado, el total final (con el motivo, si
--     se cambió) y la aceptación (quién aceptó: documento cifrado).
--   Lo registrado del pedido no cambia ni se borra: solo su estado (y la anulación). Una cotización nace enviada y solo
--     pasa a aceptada, reemplazada, rechazada o anulada. Al cerrar la transacción (triggers diferidos): el pedido tiene
--     sus dos partes y todos sus renglones, y su estado coincide con sus cotizaciones (QUOTED: una enviada; APPROVED:
--     una aceptada).
--   tenant_settings: días que vale una cotización (sin valor impuesto) y sus términos.
--   Permisos cargo.quote, cargo.read, cargo.quote.override y cargo.configure (plantilla Administrador).
--
-- Reversión (como yebo_owner; se pierden los pedidos y sus cotizaciones; antes, desactivar FORCE RLS o ir tenant a
--   tenant):
--   DROP TABLE "cargo_quotes", "cargo_items", "cargo_order_parties", "cargo_orders";
--   DROP FUNCTION cargo_records_fixed(), cargo_orders_guard(), cargo_quotes_guard(), cargo_order_complete_check();
--   DROP TYPE "cargo_item_kind", "cargo_order_status", "cargo_quote_status", "quote_acceptance_via";
--   ALTER TABLE "tenant_settings" DROP COLUMN "cargo_quote_valid_days", DROP COLUMN "cargo_quote_terms";
--   -- Tarifario: borrar los tarifarios CARGO (con sus versiones y reglas, triggers desactivados) y las reglas LINEAR;
--   ALTER TABLE "rate_rules" DROP CONSTRAINT "rate_rules_linear_price", DROP COLUMN "price_per_linear_m";
--   ALTER TABLE "rate_table_versions" DROP CONSTRAINT "rate_versions_linear_step", DROP COLUMN "linear_step";
--   ALTER TABLE "rate_tables" DROP CONSTRAINT "rate_tables_service",
--     ADD CONSTRAINT "rate_tables_service" CHECK ("service" = 'PARCEL');
--   -- rate_versions_guard(): volver a la de la 20261201010000_fase9_1_rates. LINEAR queda en el enum (PostgreSQL no lo
--   --   quita); sin uso, no estorba.
--   -- Permisos: quitarlos de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261209010000_fase10_1_cargo_quotes';

-- AlterEnum (el valor nuevo no se usa en esta misma transacción fuera de funciones: se compara como texto)
ALTER TYPE "charge_basis" ADD VALUE 'LINEAR';

-- CreateEnum
CREATE TYPE "cargo_item_kind" AS ENUM ('GENERAL', 'OVERSIZED', 'HEAVY_MACHINERY', 'MOTORCYCLE', 'CAR', 'PICKUP', 'TRUCK', 'TRACTOR');

-- CreateEnum
CREATE TYPE "cargo_order_status" AS ENUM ('REQUESTED', 'QUOTED', 'APPROVED', 'CONTRACTED', 'SCHEDULED', 'LOADED', 'IN_TRANSIT', 'UNLOADED', 'DELIVERED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "cargo_quote_status" AS ENUM ('SENT', 'ACCEPTED', 'SUPERSEDED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "quote_acceptance_via" AS ENUM ('IN_PERSON', 'PHONE', 'MESSAGE');

-- AlterTable
ALTER TABLE "rate_table_versions" ADD COLUMN     "linear_step" DECIMAL(4,2) NOT NULL DEFAULT 0.01;

-- AlterTable
ALTER TABLE "rate_rules" ADD COLUMN     "price_per_linear_m" DECIMAL(7,2);

-- AlterTable
ALTER TABLE "tenant_settings" ADD COLUMN     "cargo_quote_terms" TEXT,
ADD COLUMN     "cargo_quote_valid_days" SMALLINT;

-- CreateTable
CREATE TABLE "cargo_orders" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "channel_id" UUID NOT NULL,
    "origin_branch_id" UUID NOT NULL,
    "destination_branch_id" UUID NOT NULL,
    "status" "cargo_order_status" NOT NULL DEFAULT 'REQUESTED',
    "item_count" SMALLINT NOT NULL,
    "description" TEXT NOT NULL,
    "special_conditions" TEXT,
    "declared_value" DECIMAL(14,2),
    "created_by_kind" "membership_change_actor" NOT NULL,
    "created_by_id" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(6) NOT NULL,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" TEXT,
    "cancelled_by_kind" "membership_change_actor",
    "cancelled_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cargo_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cargo_order_parties" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "role" "shipment_party_role" NOT NULL,
    "doc_type" "party_doc_type" NOT NULL,
    "doc_number_ciphertext" BYTEA NOT NULL,
    "doc_number_bidx" BYTEA NOT NULL,
    "given_names" TEXT NOT NULL,
    "last_names" TEXT,
    "phone_ciphertext" BYTEA NOT NULL,
    "key_version" SMALLINT NOT NULL,

    CONSTRAINT "cargo_order_parties_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cargo_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "seq" SMALLINT NOT NULL,
    "kind" "cargo_item_kind" NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_weight_kg" DECIMAL(9,3) NOT NULL,
    "length_cm" SMALLINT,
    "width_cm" SMALLINT,
    "height_cm" SMALLINT,
    "goods_category_id" UUID,
    "price_class_code" TEXT,
    "plate" TEXT,
    "brand" TEXT,
    "model" TEXT,
    "color" TEXT,
    "vin" TEXT,
    "ownership_card" TEXT,

    CONSTRAINT "cargo_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cargo_quotes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "version" SMALLINT NOT NULL,
    "status" "cargo_quote_status" NOT NULL DEFAULT 'SENT',
    "rate_table_version_id" UUID,
    "route_id" UUID,
    "pricing" JSONB NOT NULL,
    "computed_total" DECIMAL(14,2) NOT NULL,
    "total" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PEN',
    "override_reason" TEXT,
    "valid_until" DATE NOT NULL,
    "terms" TEXT,
    "issued_by_kind" "membership_change_actor" NOT NULL,
    "issued_by_id" UUID NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL,
    "accepted_via" "quote_acceptance_via",
    "acceptor_doc_type" "party_doc_type",
    "acceptor_doc_ciphertext" BYTEA,
    "acceptor_doc_bidx" BYTEA,
    "acceptor_given_names" TEXT,
    "acceptor_last_names" TEXT,
    "acceptor_key_version" SMALLINT,
    "accepted_by_kind" "membership_change_actor",
    "accepted_by_id" UUID,
    "accepted_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),
    "close_reason" TEXT,
    "closed_by_kind" "membership_change_actor",
    "closed_by_id" UUID,

    CONSTRAINT "cargo_quotes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cargo_orders_tenant_id_channel_id_idx" ON "cargo_orders"("tenant_id", "channel_id");

-- CreateIndex
CREATE INDEX "cargo_orders_tenant_id_origin_branch_id_requested_at_idx" ON "cargo_orders"("tenant_id", "origin_branch_id", "requested_at");

-- CreateIndex
CREATE INDEX "cargo_orders_tenant_id_destination_branch_id_requested_at_idx" ON "cargo_orders"("tenant_id", "destination_branch_id", "requested_at");

-- CreateIndex
CREATE INDEX "cargo_orders_tenant_id_requested_at_idx" ON "cargo_orders"("tenant_id", "requested_at");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_orders_tenant_id_id_key" ON "cargo_orders"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_orders_tenant_id_code_key" ON "cargo_orders"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "cargo_order_parties_tenant_id_doc_type_doc_number_bidx_idx" ON "cargo_order_parties"("tenant_id", "doc_type", "doc_number_bidx");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_order_parties_tenant_id_id_key" ON "cargo_order_parties"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_order_parties_tenant_id_order_id_role_key" ON "cargo_order_parties"("tenant_id", "order_id", "role");

-- CreateIndex
CREATE INDEX "cargo_items_tenant_id_goods_category_id_idx" ON "cargo_items"("tenant_id", "goods_category_id");

-- CreateIndex
CREATE INDEX "cargo_items_tenant_id_plate_idx" ON "cargo_items"("tenant_id", "plate");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_items_tenant_id_id_key" ON "cargo_items"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_items_tenant_id_order_id_seq_key" ON "cargo_items"("tenant_id", "order_id", "seq");

-- CreateIndex
CREATE INDEX "cargo_quotes_tenant_id_rate_table_version_id_idx" ON "cargo_quotes"("tenant_id", "rate_table_version_id");

-- CreateIndex
CREATE INDEX "cargo_quotes_tenant_id_route_id_idx" ON "cargo_quotes"("tenant_id", "route_id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_quotes_tenant_id_id_key" ON "cargo_quotes"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_quotes_tenant_id_order_id_version_key" ON "cargo_quotes"("tenant_id", "order_id", "version");

-- AddForeignKey
ALTER TABLE "cargo_orders" ADD CONSTRAINT "cargo_orders_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_orders" ADD CONSTRAINT "cargo_orders_tenant_id_channel_id_fkey" FOREIGN KEY ("tenant_id", "channel_id") REFERENCES "sales_channels"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_orders" ADD CONSTRAINT "cargo_orders_tenant_id_origin_branch_id_fkey" FOREIGN KEY ("tenant_id", "origin_branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_orders" ADD CONSTRAINT "cargo_orders_tenant_id_destination_branch_id_fkey" FOREIGN KEY ("tenant_id", "destination_branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_order_parties" ADD CONSTRAINT "cargo_order_parties_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_order_parties" ADD CONSTRAINT "cargo_order_parties_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "cargo_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_items" ADD CONSTRAINT "cargo_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_items" ADD CONSTRAINT "cargo_items_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "cargo_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_items" ADD CONSTRAINT "cargo_items_tenant_id_goods_category_id_fkey" FOREIGN KEY ("tenant_id", "goods_category_id") REFERENCES "goods_categories"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_quotes" ADD CONSTRAINT "cargo_quotes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_quotes" ADD CONSTRAINT "cargo_quotes_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "cargo_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_quotes" ADD CONSTRAINT "cargo_quotes_tenant_id_rate_table_version_id_fkey" FOREIGN KEY ("tenant_id", "rate_table_version_id") REFERENCES "rate_table_versions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_quotes" ADD CONSTRAINT "cargo_quotes_tenant_id_route_id_fkey" FOREIGN KEY ("tenant_id", "route_id") REFERENCES "routes"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ============================================================================
-- Tarifario de carga y metro lineal
-- ============================================================================
ALTER TABLE "rate_tables" DROP CONSTRAINT "rate_tables_service";
ALTER TABLE "rate_tables" ADD CONSTRAINT "rate_tables_service" CHECK ("service" IN ('PARCEL', 'CARGO'));

ALTER TABLE "rate_table_versions"
  ADD CONSTRAINT "rate_versions_linear_step" CHECK ("linear_step" IN (0.01, 0.1, 0.5, 1));
ALTER TABLE "rate_rules"
  ADD CONSTRAINT "rate_rules_linear_price" CHECK ("price_per_linear_m" IS NULL OR "price_per_linear_m" > 0);

-- Como en la 9.1 y, además: el metro lineal solo en un tarifario de carga, y su precio en las reglas al publicar.
CREATE OR REPLACE FUNCTION "rate_versions_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.charge_basis::text = 'LINEAR' AND NOT EXISTS (
       SELECT 1 FROM rate_tables t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.rate_table_id AND t.service = 'CARGO') THEN
    RAISE EXCEPTION 'rate_table_versions: el metro lineal es solo de los tarifarios de carga' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'rate_table_versions: una versión nace en borrador' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'CANCELLED' THEN
    RAISE EXCEPTION 'rate_table_versions: una versión anulada no cambia' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'PUBLISHED' AND (NEW.status <> 'CANCELLED'
     OR (to_jsonb(NEW) - 'status' - 'cancelled_at' - 'updated_at')
        <> (to_jsonb(OLD) - 'status' - 'cancelled_at' - 'updated_at')) THEN
    RAISE EXCEPTION 'rate_table_versions: una versión publicada solo se anula' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'DRAFT' AND NEW.status = 'PUBLISHED' THEN
    IF NOT EXISTS (SELECT 1 FROM rate_rules WHERE version_id = NEW.id) THEN
      RAISE EXCEPTION 'rate_table_versions: una versión sin reglas no se publica' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM rate_rules r WHERE r.version_id = NEW.id AND (
        (r.price_per_kg IS NOT NULL) <> (NEW.charge_basis::text IN ('WEIGHT', 'GREATER_OF', 'SUM'))
        OR (r.price_per_m3 IS NOT NULL) <> (NEW.charge_basis::text IN ('VOLUME', 'SUM'))
        OR (r.price_per_package IS NOT NULL) <> (NEW.charge_basis::text = 'PER_PACKAGE')
        OR (r.fixed_price IS NOT NULL) <> (NEW.charge_basis::text = 'FIXED')
        OR (r.price_per_linear_m IS NOT NULL) <> (NEW.charge_basis::text = 'LINEAR'))) THEN
      RAISE EXCEPTION 'rate_table_versions: los precios de las reglas no son los de la forma de cobro'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- ============================================================================
-- Reglas de cada fila
-- ============================================================================
ALTER TABLE "tenant_settings"
  ADD CONSTRAINT "tenant_settings_cargo_quote" CHECK (
    ("cargo_quote_valid_days" IS NULL OR "cargo_quote_valid_days" BETWEEN 1 AND 90)
    AND ("cargo_quote_terms" IS NULL OR char_length(btrim("cargo_quote_terms")) BETWEEN 1 AND 4000));

ALTER TABLE "cargo_orders"
  ADD CONSTRAINT "cargo_orders_code" CHECK ("code" ~ '^[2-9A-HJ-NP-Z]{10}$'),
  ADD CONSTRAINT "cargo_orders_branches" CHECK ("origin_branch_id" <> "destination_branch_id"),
  ADD CONSTRAINT "cargo_orders_items" CHECK ("item_count" BETWEEN 1 AND 50),
  ADD CONSTRAINT "cargo_orders_value" CHECK ("declared_value" IS NULL OR "declared_value" > 0),
  ADD CONSTRAINT "cargo_orders_texts" CHECK (
    char_length(btrim("description")) BETWEEN 3 AND 300
    AND ("special_conditions" IS NULL OR char_length(btrim("special_conditions")) BETWEEN 1 AND 500)),
  ADD CONSTRAINT "cargo_orders_cancellation" CHECK (
    ("status" = 'CANCELLED') = ("cancelled_at" IS NOT NULL)
    AND num_nonnulls("cancelled_at", "cancel_reason", "cancelled_by_kind", "cancelled_by_id") IN (0, 4)
    AND ("cancel_reason" IS NULL OR char_length(btrim("cancel_reason")) BETWEEN 3 AND 300));

ALTER TABLE "cargo_order_parties"
  ADD CONSTRAINT "cargo_order_parties_names" CHECK (
    char_length(btrim("given_names")) BETWEEN 1 AND 80
    AND ("doc_type" = 'RUC') = ("last_names" IS NULL)
    AND ("last_names" IS NULL OR char_length(btrim("last_names")) BETWEEN 1 AND 80)),
  -- IV (12) + etiqueta (16) + al menos un byte; índice HMAC-SHA256.
  ADD CONSTRAINT "cargo_order_parties_crypto" CHECK (
    octet_length("doc_number_ciphertext") > 28 AND octet_length("phone_ciphertext") > 28
    AND octet_length("doc_number_bidx") = 32 AND "key_version" >= 1);

-- F10-Q1 y F10-Q9: un vehículo va solo en su renglón, con su placa, marca, modelo, color, clase de tarifa y medidas;
-- la carga no lleva datos de vehículo ni clase de tarifa. La sobredimensionada y la maquinaria llevan medidas.
ALTER TABLE "cargo_items"
  ADD CONSTRAINT "cargo_items_seq" CHECK ("seq" BETWEEN 1 AND 50),
  ADD CONSTRAINT "cargo_items_quantity" CHECK ("quantity" BETWEEN 1 AND 9999),
  ADD CONSTRAINT "cargo_items_weight" CHECK ("unit_weight_kg" > 0 AND "unit_weight_kg" <= 200000),
  ADD CONSTRAINT "cargo_items_size" CHECK (
    num_nonnulls("length_cm", "width_cm", "height_cm") IN (0, 3)
    AND ("length_cm" IS NULL OR ("length_cm" BETWEEN 1 AND 4000 AND "width_cm" BETWEEN 1 AND 1000
                                 AND "height_cm" BETWEEN 1 AND 1000))
    AND ("kind" = 'GENERAL' OR "length_cm" IS NOT NULL)),
  ADD CONSTRAINT "cargo_items_vehicle" CHECK (
    CASE WHEN "kind" IN ('MOTORCYCLE', 'CAR', 'PICKUP', 'TRUCK', 'TRACTOR') THEN
      "quantity" = 1 AND "goods_category_id" IS NULL
      AND num_nonnulls("price_class_code", "plate", "brand", "model", "color") = 5
    ELSE
      num_nonnulls("price_class_code", "plate", "brand", "model", "color", "vin", "ownership_card") = 0
    END),
  ADD CONSTRAINT "cargo_items_texts" CHECK (
    char_length(btrim("description")) BETWEEN 3 AND 200
    AND ("price_class_code" IS NULL OR "price_class_code" ~ '^[A-Z][A-Z0-9_]{1,23}$')
    AND ("plate" IS NULL OR "plate" ~ '^[A-Z0-9-]{3,10}$')
    AND ("brand" IS NULL OR char_length(btrim("brand")) BETWEEN 1 AND 40)
    AND ("model" IS NULL OR char_length(btrim("model")) BETWEEN 1 AND 40)
    AND ("color" IS NULL OR char_length(btrim("color")) BETWEEN 1 AND 40)
    AND ("vin" IS NULL OR "vin" ~ '^[A-HJ-NPR-Z0-9]{17}$')
    AND ("ownership_card" IS NULL OR char_length(btrim("ownership_card")) BETWEEN 1 AND 30));

-- F10-Q4: el total final es el calculado, o uno distinto con su motivo. F10-Q5: la aceptación completa, con quién
-- aceptó (documento cifrado) y quién lo anotó; cerrada (reemplazada, rechazada o anulada), con su momento y autor.
ALTER TABLE "cargo_quotes"
  ADD CONSTRAINT "cargo_quotes_version" CHECK ("version" >= 1),
  ADD CONSTRAINT "cargo_quotes_amounts" CHECK (
    "currency" = 'PEN' AND "computed_total" > 0 AND "total" > 0
    AND ("override_reason" IS NULL) = ("total" = "computed_total")
    AND ("override_reason" IS NULL OR char_length(btrim("override_reason")) BETWEEN 3 AND 300)),
  ADD CONSTRAINT "cargo_quotes_pricing" CHECK (
    jsonb_typeof("pricing") = 'object' AND num_nonnulls("rate_table_version_id", "route_id") >= 1),
  ADD CONSTRAINT "cargo_quotes_terms" CHECK ("terms" IS NULL OR char_length(btrim("terms")) BETWEEN 1 AND 4000),
  ADD CONSTRAINT "cargo_quotes_acceptance" CHECK (
    num_nonnulls("accepted_via", "acceptor_doc_type", "acceptor_doc_ciphertext", "acceptor_doc_bidx",
                 "acceptor_given_names", "acceptor_key_version", "accepted_by_kind", "accepted_by_id",
                 "accepted_at") = CASE WHEN "status" = 'ACCEPTED' THEN 9 ELSE 0 END
    AND ("acceptor_last_names" IS NULL OR "status" = 'ACCEPTED')
    AND ("status" <> 'ACCEPTED' OR (
      ("acceptor_doc_type" = 'RUC') = ("acceptor_last_names" IS NULL)
      AND char_length(btrim("acceptor_given_names")) BETWEEN 1 AND 80
      AND ("acceptor_last_names" IS NULL OR char_length(btrim("acceptor_last_names")) BETWEEN 1 AND 80)
      AND octet_length("acceptor_doc_ciphertext") > 28 AND octet_length("acceptor_doc_bidx") = 32
      AND "acceptor_key_version" >= 1))),
  ADD CONSTRAINT "cargo_quotes_closing" CHECK (
    num_nonnulls("closed_at", "closed_by_kind", "closed_by_id")
      = CASE WHEN "status" IN ('SUPERSEDED', 'REJECTED', 'CANCELLED') THEN 3 ELSE 0 END
    AND ("close_reason" IS NOT NULL) = ("status" IN ('REJECTED', 'CANCELLED'))
    AND ("close_reason" IS NULL OR char_length(btrim("close_reason")) BETWEEN 3 AND 300));
-- Una enviada y una aceptada, como mucho, por pedido.
CREATE UNIQUE INDEX "cargo_quotes_one_sent" ON "cargo_quotes"("tenant_id", "order_id") WHERE "status" = 'SENT';
CREATE UNIQUE INDEX "cargo_quotes_one_accepted" ON "cargo_quotes"("tenant_id", "order_id") WHERE "status" = 'ACCEPTED';

-- Partes y renglones no cambian ni se borran.
CREATE FUNCTION cargo_records_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Lo registrado en un pedido de carga no cambia ni se borra (%)', TG_TABLE_NAME
    USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER cargo_order_parties_fixed BEFORE UPDATE OR DELETE ON "cargo_order_parties"
  FOR EACH ROW EXECUTE FUNCTION cargo_records_fixed();
CREATE TRIGGER cargo_items_fixed BEFORE UPDATE OR DELETE ON "cargo_items"
  FOR EACH ROW EXECUTE FUNCTION cargo_records_fixed();

-- El pedido nace REQUESTED; después solo cambian su estado y su anulación (F6; los estados de la 10.2 y la 10.3
-- llegarán con sus migraciones). No se borra.
CREATE FUNCTION cargo_orders_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un pedido de carga no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'REQUESTED' THEN
      RAISE EXCEPTION 'Un pedido de carga nace solicitado' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'cancelled_at' - 'cancel_reason' - 'cancelled_by_kind' - 'cancelled_by_id' - 'updated_at')
     <> (to_jsonb(OLD) - 'status' - 'cancelled_at' - 'cancel_reason' - 'cancelled_by_kind' - 'cancelled_by_id' - 'updated_at')
  THEN
    RAISE EXCEPTION 'De un pedido de carga solo cambian su estado y su anulación' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'CANCELLED' THEN
    RAISE EXCEPTION 'Un pedido de carga anulado no cambia' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'REQUESTED' AND NEW.status IN ('QUOTED', 'CANCELLED'))
    OR (OLD.status = 'QUOTED' AND NEW.status IN ('REQUESTED', 'APPROVED', 'CANCELLED'))
    OR (OLD.status = 'APPROVED' AND NEW.status = 'CANCELLED')) THEN
    RAISE EXCEPTION 'Un pedido de carga no pasa de % a %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cargo_orders_guard BEFORE INSERT OR UPDATE OR DELETE ON "cargo_orders"
  FOR EACH ROW EXECUTE FUNCTION cargo_orders_guard();

-- Una cotización nace enviada, con el número siguiente y la clave de su pedido; después solo se acepta, se reemplaza, se
-- rechaza o se anula (definitivo), sin tocar lo cotizado. No se borra.
CREATE FUNCTION cargo_quotes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE last_version int;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una cotización de carga no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'SENT' THEN
      RAISE EXCEPTION 'Una cotización de carga nace enviada' USING ERRCODE = 'check_violation';
    END IF;
    SELECT max(version) INTO last_version FROM cargo_quotes
     WHERE tenant_id = NEW.tenant_id AND order_id = NEW.order_id;
    IF NEW.version <> coalesce(last_version, 0) + 1 THEN
      RAISE EXCEPTION 'Las cotizaciones de un pedido se numeran sin saltos' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'accepted_via' - 'acceptor_doc_type' - 'acceptor_doc_ciphertext' - 'acceptor_doc_bidx'
        - 'acceptor_given_names' - 'acceptor_last_names' - 'acceptor_key_version' - 'accepted_by_kind'
        - 'accepted_by_id' - 'accepted_at' - 'closed_at' - 'close_reason' - 'closed_by_kind' - 'closed_by_id')
     <> (to_jsonb(OLD) - 'status' - 'accepted_via' - 'acceptor_doc_type' - 'acceptor_doc_ciphertext' - 'acceptor_doc_bidx'
        - 'acceptor_given_names' - 'acceptor_last_names' - 'acceptor_key_version' - 'accepted_by_kind'
        - 'accepted_by_id' - 'accepted_at' - 'closed_at' - 'close_reason' - 'closed_by_kind' - 'closed_by_id')
     OR OLD.status <> 'SENT' OR NEW.status = 'SENT' THEN
    RAISE EXCEPTION 'Una cotización de carga enviada solo se acepta, se reemplaza, se rechaza o se anula'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cargo_quotes_guard BEFORE INSERT OR UPDATE OR DELETE ON "cargo_quotes"
  FOR EACH ROW EXECUTE FUNCTION cargo_quotes_guard();

-- Al cerrar la transacción: el pedido tiene sus dos partes y todos sus renglones numerados, y su estado coincide con
-- sus cotizaciones (QUOTED: una enviada; APPROVED: una aceptada; REQUESTED: ni enviada ni aceptada).
CREATE FUNCTION cargo_order_complete_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  oid uuid;
  o cargo_orders%ROWTYPE;
  n int;
BEGIN
  IF TG_TABLE_NAME = 'cargo_orders' THEN oid := NEW.id; ELSE oid := NEW.order_id; END IF;
  SELECT * INTO o FROM cargo_orders WHERE tenant_id = NEW.tenant_id AND id = oid;
  SELECT count(*) INTO n FROM cargo_order_parties WHERE tenant_id = o.tenant_id AND order_id = oid;
  IF n <> 2 THEN
    RAISE EXCEPTION 'Un pedido de carga tiene remitente y consignatario'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_orders_parties';
  END IF;
  SELECT count(*) INTO n FROM cargo_items WHERE tenant_id = o.tenant_id AND order_id = oid;
  IF n <> o.item_count OR NOT EXISTS (
       SELECT 1 FROM cargo_items WHERE tenant_id = o.tenant_id AND order_id = oid AND seq = o.item_count) THEN
    RAISE EXCEPTION 'Un pedido de carga tiene todos sus renglones, numerados'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_orders_all_items';
  END IF;
  -- Una enviada, solo y siempre en QUOTED; una aceptada, siempre en APPROVED y nunca antes.
  IF (o.status = 'QUOTED') <> EXISTS (
       SELECT 1 FROM cargo_quotes q WHERE q.tenant_id = o.tenant_id AND q.order_id = oid AND q.status = 'SENT')
     OR (o.status = 'APPROVED' AND NOT EXISTS (
       SELECT 1 FROM cargo_quotes q WHERE q.tenant_id = o.tenant_id AND q.order_id = oid AND q.status = 'ACCEPTED'))
     OR (o.status IN ('REQUESTED', 'QUOTED') AND EXISTS (
       SELECT 1 FROM cargo_quotes q WHERE q.tenant_id = o.tenant_id AND q.order_id = oid AND q.status = 'ACCEPTED')) THEN
    RAISE EXCEPTION 'El estado del pedido de carga no coincide con sus cotizaciones'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_orders_quotes';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cargo_orders_complete AFTER INSERT OR UPDATE ON "cargo_orders"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cargo_order_complete_check();
CREATE CONSTRAINT TRIGGER cargo_order_parties_complete AFTER INSERT ON "cargo_order_parties"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cargo_order_complete_check();
CREATE CONSTRAINT TRIGGER cargo_items_complete AFTER INSERT ON "cargo_items"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cargo_order_complete_check();
CREATE CONSTRAINT TRIGGER cargo_quotes_complete AFTER INSERT OR UPDATE ON "cargo_quotes"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cargo_order_complete_check();

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "cargo_orders" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cargo_orders" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cargo_orders"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "cargo_order_parties" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cargo_order_parties" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cargo_order_parties"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "cargo_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cargo_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cargo_items"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "cargo_quotes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cargo_quotes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cargo_quotes"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034)
-- ============================================================================
GRANT SELECT, INSERT ON "cargo_orders", "cargo_order_parties", "cargo_items", "cargo_quotes" TO yebo_app;
GRANT UPDATE ("status", "cancelled_at", "cancel_reason", "cancelled_by_kind", "cancelled_by_id", "updated_at")
  ON "cargo_orders" TO yebo_app;
GRANT UPDATE ("status", "accepted_via", "acceptor_doc_type", "acceptor_doc_ciphertext", "acceptor_doc_bidx",
              "acceptor_given_names", "acceptor_last_names", "acceptor_key_version", "accepted_by_kind",
              "accepted_by_id", "accepted_at", "closed_at", "close_reason", "closed_by_kind", "closed_by_id")
  ON "cargo_quotes" TO yebo_app;
GRANT UPDATE ("linear_step") ON "rate_table_versions" TO yebo_app;
GRANT UPDATE ("cargo_quote_valid_days", "cargo_quote_terms") ON "tenant_settings" TO yebo_app;

-- ============================================================================
-- Permisos de la carga (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'cargo.quote', 'CARGO',
   'Registrar pedidos de carga y de vehículos, cotizarlos y anotar su aceptación', false, now()),
  (gen_random_uuid(), 'cargo.read', 'CARGO', 'Buscar y ver los pedidos de carga y sus cotizaciones', false, now()),
  (gen_random_uuid(), 'cargo.quote.override', 'CARGO',
   'Cotizar la carga con un total distinto del calculado, con su motivo', true, now()),
  (gen_random_uuid(), 'cargo.configure', 'CARGO',
   'Configurar la vigencia y los términos de las cotizaciones de carga', true, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "permissions" SET "description" = 'Gestionar los tarifarios de encomiendas y de carga, y las categorías de mercancía',
                         "updated_at" = now()
 WHERE "code" = 'rates.manage';

UPDATE "role_templates" SET
  "permission_codes" = "permission_codes"
    || ARRAY(SELECT c FROM unnest(ARRAY['cargo.quote', 'cargo.read', 'cargo.quote.override', 'cargo.configure']) c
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
       WHERE p.code IN ('cargo.quote', 'cargo.read', 'cargo.quote.override', 'cargo.configure')
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
