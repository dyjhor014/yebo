-- Fase 8.3 · Confirmación con pago y boletos (main-flows F2; data-dictionary §7 y §8; ADR-011; decisiones F8-Q1, F8-Q6
-- y F8-Q10 del responsable, 2026-11-25; etapa autorizada el 2026-11-27).
--   sales (capa L2): la venta que confirma una reserva, con sus líneas y los pagos que la cubren. Nace CONFIRMED con el
--     pago completo (F8-Q1); sin impuestos todavía (S5). Sus montos no cambian; solo su estado (trigger).
--   sale_lines: una línea por pasajero con su origen tipado (booking_item_id), el precio copiado y el descuento manual
--     con motivo (F8-Q10). Una sola línea activa por pasajero. Solo cambia su estado.
--   payments / payment_allocations: pagos registrados (efectivo, tarjeta, transferencia, billetera Yape o Plin, pasarela)
--     con su referencia, sin caja (Fase 11). Un pago de pasarela no se registra dos veces (proveedor y referencia).
--   tickets: boleto ISSUED de un pasajero confirmado, con código legible y la firma Ed25519 del QR (ADR-011). Uno
--     vigente por pasajero (índice único parcial). No se borra.
--   ticket_signing_keys: clave Ed25519 de la empresa; la privada CIFRADA (AES-256-GCM, AAD de fila y columna). Una
--     vigente por empresa.
--   bookings: sale_id y quién confirmó; bookings_guard los deja poner solo al confirmar (HOLD → CONFIRMED).
--   Permiso sales.discount (sensible), en la plantilla Administrador y sus roles.
--
-- Reversión (como yebo_owner; se pierden las ventas, los pagos y los boletos; antes, devolver a HOLD las reservas
--   confirmadas o anularlas, y sus asignaciones a HELD o RELEASED):
--   ALTER TABLE "bookings" DROP CONSTRAINT "bookings_confirmed", DROP CONSTRAINT "bookings_tenant_id_sale_id_fkey",
--     DROP COLUMN "sale_id", DROP COLUMN "confirmed_at", DROP COLUMN "confirmed_by_kind", DROP COLUMN "confirmed_by_id";
--   -- bookings_guard(): volver a la versión de la 20261125010000_fase8_2_bookings.
--   DROP TABLE "tickets", "ticket_signing_keys", "payment_allocations", "payments", "sale_lines", "sales";
--   DROP FUNCTION sales_guard(), sale_lines_guard(), payments_guard(), payment_allocations_guard(), tickets_guard(),
--                 ticket_signing_keys_guard();
--   DROP TYPE "signing_key_status", "ticket_status", "wallet_brand", "sale_payment_status", "sale_payment_method",
--             "sale_line_status", "sale_line_concept", "sale_status";
--   -- Permiso sales.discount: quitarlo de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261127010000_fase8_3_tickets';
-- CreateEnum
CREATE TYPE "sale_status" AS ENUM ('OPEN', 'CONFIRMED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "sale_line_concept" AS ENUM ('PASSENGER_FARE');

-- CreateEnum
CREATE TYPE "sale_line_status" AS ENUM ('ACTIVE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "sale_payment_method" AS ENUM ('CASH', 'CARD', 'BANK_TRANSFER', 'WALLET', 'GATEWAY');

-- CreateEnum
CREATE TYPE "sale_payment_status" AS ENUM ('CONFIRMED', 'REVERSED');

-- CreateEnum
CREATE TYPE "wallet_brand" AS ENUM ('YAPE', 'PLIN');

-- CreateEnum
CREATE TYPE "ticket_status" AS ENUM ('ISSUED', 'CHECKED_IN', 'BOARDED', 'COMPLETED', 'NO_SHOW', 'CANCELLED', 'REFUNDED', 'EXCHANGED');

-- CreateEnum
CREATE TYPE "signing_key_status" AS ENUM ('ACTIVE', 'RETIRED');

-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "confirmed_at" TIMESTAMPTZ(6),
ADD COLUMN     "confirmed_by_id" UUID,
ADD COLUMN     "confirmed_by_kind" "membership_change_actor",
ADD COLUMN     "sale_id" UUID;

-- CreateTable
CREATE TABLE "sales" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "channel_id" UUID NOT NULL,
    "status" "sale_status" NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PEN',
    "subtotal" DECIMAL(14,2) NOT NULL,
    "discount_total" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(14,2) NOT NULL,
    "paid_total" DECIMAL(14,2) NOT NULL,
    "created_by_kind" "membership_change_actor" NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sales_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_lines" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "concept" "sale_line_concept" NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit_price" DECIMAL(14,2) NOT NULL,
    "discount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "discount_reason" TEXT,
    "line_total" DECIMAL(14,2) NOT NULL,
    "booking_item_id" UUID,
    "status" "sale_line_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "method" "sale_payment_method" NOT NULL,
    "wallet_brand" "wallet_brand",
    "amount" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'PEN',
    "status" "sale_payment_status" NOT NULL DEFAULT 'CONFIRMED',
    "reference" TEXT,
    "provider" TEXT,
    "received_by_kind" "membership_change_actor" NOT NULL,
    "received_by_id" UUID NOT NULL,
    "received_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_allocations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tickets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "booking_item_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "status" "ticket_status" NOT NULL DEFAULT 'ISSUED',
    "signing_key_id" UUID NOT NULL,
    "qr_payload_version" SMALLINT NOT NULL,
    "qr_signature" BYTEA NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL,
    "issued_by_kind" "membership_change_actor" NOT NULL,
    "issued_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tickets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ticket_signing_keys" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "public_key" BYTEA NOT NULL,
    "private_key_ciphertext" BYTEA NOT NULL,
    "key_version" SMALLINT NOT NULL,
    "status" "signing_key_status" NOT NULL DEFAULT 'ACTIVE',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retired_at" TIMESTAMPTZ(6),

    CONSTRAINT "ticket_signing_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sales_tenant_id_channel_id_idx" ON "sales"("tenant_id", "channel_id");

-- CreateIndex
CREATE UNIQUE INDEX "sales_tenant_id_id_key" ON "sales"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "sales_tenant_id_code_key" ON "sales"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "sale_lines_tenant_id_sale_id_idx" ON "sale_lines"("tenant_id", "sale_id");

-- CreateIndex
CREATE INDEX "sale_lines_tenant_id_booking_item_id_idx" ON "sale_lines"("tenant_id", "booking_item_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_lines_tenant_id_id_key" ON "sale_lines"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payments_tenant_id_id_key" ON "payments"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "payment_allocations_tenant_id_sale_id_idx" ON "payment_allocations"("tenant_id", "sale_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_allocations_tenant_id_id_key" ON "payment_allocations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_allocations_tenant_id_payment_id_sale_id_key" ON "payment_allocations"("tenant_id", "payment_id", "sale_id");

-- CreateIndex
CREATE INDEX "tickets_tenant_id_booking_item_id_idx" ON "tickets"("tenant_id", "booking_item_id");

-- CreateIndex
CREATE INDEX "tickets_tenant_id_signing_key_id_idx" ON "tickets"("tenant_id", "signing_key_id");

-- CreateIndex
CREATE UNIQUE INDEX "tickets_tenant_id_id_key" ON "tickets"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tickets_tenant_id_code_key" ON "tickets"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_signing_keys_tenant_id_id_key" ON "ticket_signing_keys"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "bookings_tenant_id_sale_id_idx" ON "bookings"("tenant_id", "sale_id");

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_tenant_id_sale_id_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "sales"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_tenant_id_channel_id_fkey" FOREIGN KEY ("tenant_id", "channel_id") REFERENCES "sales_channels"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_tenant_id_sale_id_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "sales"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_tenant_id_booking_item_id_fkey" FOREIGN KEY ("tenant_id", "booking_item_id") REFERENCES "booking_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_tenant_id_payment_id_fkey" FOREIGN KEY ("tenant_id", "payment_id") REFERENCES "payments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "payment_allocations" ADD CONSTRAINT "payment_allocations_tenant_id_sale_id_fkey" FOREIGN KEY ("tenant_id", "sale_id") REFERENCES "sales"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_tenant_id_booking_item_id_fkey" FOREIGN KEY ("tenant_id", "booking_item_id") REFERENCES "booking_items"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_tenant_id_signing_key_id_fkey" FOREIGN KEY ("tenant_id", "signing_key_id") REFERENCES "ticket_signing_keys"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ticket_signing_keys" ADD CONSTRAINT "ticket_signing_keys_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ============================================================================
-- Reglas
-- ============================================================================
ALTER TABLE "bookings"
  ADD CONSTRAINT "bookings_confirmed" CHECK (
    num_nulls("sale_id", "confirmed_at", "confirmed_by_kind", "confirmed_by_id") IN (0, 4)
    AND ("status" <> 'CONFIRMED' OR "sale_id" IS NOT NULL)
    AND ("status" NOT IN ('HOLD', 'EXPIRED') OR "sale_id" IS NULL));

ALTER TABLE "sales"
  ADD CONSTRAINT "sales_code" CHECK ("code" ~ '^[2-9A-HJ-NP-Z]{8}$'),
  ADD CONSTRAINT "sales_currency" CHECK ("currency" = 'PEN'),
  ADD CONSTRAINT "sales_amounts" CHECK (
    "subtotal" >= 0 AND "discount_total" >= 0 AND "discount_total" <= "subtotal"
    AND "total" = "subtotal" - "discount_total" AND "paid_total" >= 0),
  -- F8-Q1: una venta confirmada está pagada por completo.
  ADD CONSTRAINT "sales_paid" CHECK ("status" <> 'CONFIRMED' OR "paid_total" = "total");

ALTER TABLE "sale_lines"
  ADD CONSTRAINT "sale_lines_description" CHECK (
    "description" = btrim("description") AND char_length("description") BETWEEN 1 AND 200),
  ADD CONSTRAINT "sale_lines_amounts" CHECK (
    "quantity" >= 1 AND "unit_price" >= 0 AND "discount" >= 0 AND "discount" <= "quantity" * "unit_price"
    AND "line_total" = "quantity" * "unit_price" - "discount"),
  -- F8-Q10: todo descuento lleva su motivo.
  ADD CONSTRAINT "sale_lines_discount_reason" CHECK (
    ("discount" > 0) = ("discount_reason" IS NOT NULL)
    AND ("discount_reason" IS NULL OR char_length(btrim("discount_reason")) BETWEEN 3 AND 300)),
  -- Un solo origen por línea (hoy, el pasajero de una reserva; luego equipaje, encomiendas, carga…).
  ADD CONSTRAINT "sale_lines_origin" CHECK (
    num_nonnulls("booking_item_id") = 1
    AND ("concept" = 'PASSENGER_FARE') = ("booking_item_id" IS NOT NULL));

CREATE UNIQUE INDEX "sale_lines_one_active_per_item" ON "sale_lines"("tenant_id", "booking_item_id")
  WHERE "status" = 'ACTIVE' AND "booking_item_id" IS NOT NULL;

ALTER TABLE "payments"
  ADD CONSTRAINT "payments_amount" CHECK ("amount" > 0),
  ADD CONSTRAINT "payments_currency" CHECK ("currency" = 'PEN'),
  ADD CONSTRAINT "payments_wallet" CHECK (("method" = 'WALLET') = ("wallet_brand" IS NOT NULL)),
  -- La referencia (n.º de operación, voucher) es obligatoria salvo en efectivo.
  ADD CONSTRAINT "payments_reference" CHECK (
    ("method" = 'CASH' OR "reference" IS NOT NULL)
    AND ("reference" IS NULL OR ("reference" = btrim("reference") AND char_length("reference") BETWEEN 1 AND 100))),
  ADD CONSTRAINT "payments_provider" CHECK (
    ("method" = 'GATEWAY') = ("provider" IS NOT NULL)
    AND ("provider" IS NULL OR "provider" ~ '^[a-z0-9_-]{2,40}$'));

CREATE UNIQUE INDEX "payments_gateway_reference" ON "payments"("tenant_id", "provider", "reference")
  WHERE "method" = 'GATEWAY';

ALTER TABLE "payment_allocations"
  ADD CONSTRAINT "payment_allocations_amount" CHECK ("amount" > 0);

ALTER TABLE "tickets"
  ADD CONSTRAINT "tickets_code" CHECK ("code" ~ '^[2-9A-HJ-NP-Z]{10}$'),
  ADD CONSTRAINT "tickets_qr" CHECK ("qr_payload_version" >= 1 AND octet_length("qr_signature") = 64);

-- Un boleto vigente por pasajero (capacity-and-inventory §5: doble emisión).
CREATE UNIQUE INDEX "tickets_one_current_per_item" ON "tickets"("tenant_id", "booking_item_id")
  WHERE "status" NOT IN ('CANCELLED', 'REFUNDED', 'EXCHANGED');

ALTER TABLE "ticket_signing_keys"
  -- SPKI DER de una clave Ed25519: 12 bytes de cabecera + 32 de clave.
  ADD CONSTRAINT "ticket_signing_keys_public" CHECK (octet_length("public_key") = 44),
  ADD CONSTRAINT "ticket_signing_keys_private" CHECK (
    octet_length("private_key_ciphertext") > 28 AND "key_version" >= 1),
  ADD CONSTRAINT "ticket_signing_keys_retired" CHECK (("status" = 'RETIRED') = ("retired_at" IS NOT NULL));

CREATE UNIQUE INDEX "ticket_signing_keys_one_active" ON "ticket_signing_keys"("tenant_id") WHERE "status" = 'ACTIVE';

-- Reserva (reemplaza la de la 8.2): además, la venta y quién confirmó se ponen una sola vez, al confirmar.
CREATE OR REPLACE FUNCTION bookings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF (NEW.sale_id, NEW.confirmed_at, NEW.confirmed_by_kind, NEW.confirmed_by_id)
     IS DISTINCT FROM (OLD.sale_id, OLD.confirmed_at, OLD.confirmed_by_kind, OLD.confirmed_by_id)
     AND NOT (OLD.status = 'HOLD' AND NEW.status = 'CONFIRMED' AND OLD.sale_id IS NULL) THEN
    RAISE EXCEPTION 'La venta de una reserva se registra al confirmarla y no cambia' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Venta: sus montos, su canal y su autor no cambian; solo su estado. No se borra.
CREATE FUNCTION sales_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una venta no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW.status <> OLD.status
     AND (OLD.status, NEW.status) NOT IN (('OPEN', 'CONFIRMED'), ('OPEN', 'CANCELLED'), ('CONFIRMED', 'CANCELLED')) THEN
    RAISE EXCEPTION 'Transición de venta no permitida: % → %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sales_transition';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.code, NEW.channel_id, NEW.currency, NEW.subtotal, NEW.discount_total, NEW.total,
      NEW.paid_total, NEW.created_by_kind, NEW.created_by_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.code, OLD.channel_id, OLD.currency, OLD.subtotal, OLD.discount_total, OLD.total,
      OLD.paid_total, OLD.created_by_kind, OLD.created_by_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Una venta solo cambia de estado' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sales_guard BEFORE UPDATE OR DELETE ON "sales" FOR EACH ROW EXECUTE FUNCTION sales_guard();

-- Línea: solo pasa de ACTIVE a CANCELLED (8.4); lo demás no cambia. No se borra.
CREATE FUNCTION sale_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una línea de venta no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.sale_id, NEW.concept, NEW.description, NEW.quantity, NEW.unit_price, NEW.discount,
      NEW.discount_reason, NEW.line_total, NEW.booking_item_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.sale_id, OLD.concept, OLD.description, OLD.quantity, OLD.unit_price, OLD.discount,
      OLD.discount_reason, OLD.line_total, OLD.booking_item_id, OLD.created_at)
     OR (NEW.status <> OLD.status AND NOT (OLD.status = 'ACTIVE' AND NEW.status = 'CANCELLED')) THEN
    RAISE EXCEPTION 'Una línea de venta solo se anula' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sale_lines_guard BEFORE UPDATE OR DELETE ON "sale_lines"
  FOR EACH ROW EXECUTE FUNCTION sale_lines_guard();

-- Pago: solo pasa de CONFIRMED a REVERSED (con la caja, Fase 11); lo demás no cambia. No se borra.
CREATE FUNCTION payments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un pago no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.method, NEW.wallet_brand, NEW.amount, NEW.currency, NEW.reference, NEW.provider,
      NEW.received_by_kind, NEW.received_by_id, NEW.received_at, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.method, OLD.wallet_brand, OLD.amount, OLD.currency, OLD.reference, OLD.provider,
      OLD.received_by_kind, OLD.received_by_id, OLD.received_at, OLD.created_at)
     OR (NEW.status <> OLD.status AND NOT (OLD.status = 'CONFIRMED' AND NEW.status = 'REVERSED')) THEN
    RAISE EXCEPTION 'Un pago solo se revierte' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payments_guard BEFORE UPDATE OR DELETE ON "payments" FOR EACH ROW EXECUTE FUNCTION payments_guard();

CREATE FUNCTION payment_allocations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'La aplicación de un pago no cambia ni se borra' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER payment_allocations_guard BEFORE UPDATE OR DELETE ON "payment_allocations"
  FOR EACH ROW EXECUTE FUNCTION payment_allocations_guard();

-- Boleto: nace ISSUED, de un pasajero confirmado y con la clave vigente de la empresa; después solo cambia su estado
-- (embarque y anulación, 8.4 y 8.5). No se borra.
CREATE FUNCTION tickets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un boleto no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'ISSUED' THEN
      RAISE EXCEPTION 'Un boleto nace emitido' USING ERRCODE = 'check_violation';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM booking_items i
                    WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.booking_item_id AND i.status = 'CONFIRMED') THEN
      RAISE EXCEPTION 'Solo se emite el boleto de un pasajero confirmado'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'tickets_item_confirmed';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM ticket_signing_keys k
                    WHERE k.tenant_id = NEW.tenant_id AND k.id = NEW.signing_key_id AND k.status = 'ACTIVE') THEN
      RAISE EXCEPTION 'El boleto se firma con la clave vigente de la empresa'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'tickets_active_key';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.booking_item_id, NEW.code, NEW.signing_key_id, NEW.qr_payload_version,
      NEW.qr_signature, NEW.issued_at, NEW.issued_by_kind, NEW.issued_by_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.booking_item_id, OLD.code, OLD.signing_key_id, OLD.qr_payload_version,
      OLD.qr_signature, OLD.issued_at, OLD.issued_by_kind, OLD.issued_by_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Un boleto solo cambia de estado' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tickets_guard BEFORE INSERT OR UPDATE OR DELETE ON "tickets"
  FOR EACH ROW EXECUTE FUNCTION tickets_guard();

-- Clave de firma: solo se retira (una vez); no cambia ni se borra.
CREATE FUNCTION ticket_signing_keys_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una clave de firma no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.public_key, NEW.private_key_ciphertext, NEW.key_version, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.public_key, OLD.private_key_ciphertext, OLD.key_version, OLD.created_at)
     OR OLD.status = 'RETIRED' THEN
    RAISE EXCEPTION 'Una clave de firma solo se retira, una vez' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ticket_signing_keys_guard BEFORE UPDATE OR DELETE ON "ticket_signing_keys"
  FOR EACH ROW EXECUTE FUNCTION ticket_signing_keys_guard();

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "sales" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sales" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sales"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE "sale_lines" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "sale_lines" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "sale_lines"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE "payments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "payments"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE "payment_allocations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "payment_allocations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "payment_allocations"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE "tickets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tickets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tickets"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE "ticket_signing_keys" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ticket_signing_keys" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ticket_signing_keys"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034). yebo_backoffice no ve ventas, pagos ni boletos (datos de la empresa y de sus pasajeros).
-- ============================================================================
GRANT SELECT, INSERT ON "sales", "sale_lines", "payments", "payment_allocations", "tickets", "ticket_signing_keys"
  TO yebo_app;
GRANT UPDATE ("sale_id", "confirmed_at", "confirmed_by_kind", "confirmed_by_id") ON "bookings" TO yebo_app;

-- ============================================================================
-- Permiso sales.discount (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'sales.discount', 'SALES',
   'Aplicar un descuento manual en una venta del mostrador, con su motivo', true, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET "permission_codes" = "permission_codes" || ARRAY['sales.discount']::text[],
       "updated_at" = now()
 WHERE "code" = 'ADMIN' AND NOT ('sales.discount' = ANY ("permission_codes"));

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
       WHERE p.code = 'sales.discount'
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
