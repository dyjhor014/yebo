-- Fase 9.4a · Entrega de encomiendas (data-dictionary §9; shipments.md §1; ADR-017; plan de la Fase 9: F9-Q4, Q5 y Q11).
--   delivery_confirmations: quién recogió (documento CIFRADO), cómo y qué bultos. delivery_pin_attempts: cada intento.
--   shipment_pickup_authorizations: a quién más deja recoger el remitente. delivery_pin_resets: reemplazos de la clave.
--   shipment_authorizations / shipment_approvals: aprobación de otra persona (cuatro ojos), vigente 15 minutos.
--   shipment_delivery_secrets: yebo_app ya lee el hash (para verificar); su estado cambia, el hash no.
--   Al cerrar (triggers diferidos): los fallos de la clave son los de sus intentos, y una entrega está pagada, con la clave
--     consumida (o sin clave vigente) y con sus bultos.
--   Permisos shipments.deliver y shipments.pin.reset (plantilla Administrador).
--
-- Reversión (como yebo_owner; se pierden las entregas y los intentos; antes, los bultos DELIVERED vuelven a STORED en el
--   almacén de su sucursal de destino):
--   ALTER TABLE "shipment_packages" DROP CONSTRAINT "shipment_packages_delivered", DROP COLUMN "delivery_id";
--   DROP TABLE "delivery_confirmations", "delivery_pin_resets", "shipment_approvals", "shipment_authorizations",
--     "delivery_pin_attempts", "shipment_pickup_authorizations";
--   DROP TRIGGER shipment_secrets_guard ON "shipment_delivery_secrets"; DROP TRIGGER shipment_secrets_counted ON "shipment_delivery_secrets";
--   DROP FUNCTION shipment_secrets_guard(), pin_attempts_check(), delivery_records_fixed(), shipment_pickups_guard(),
--     shipment_authorizations_guard(), shipment_approvals_guard(), delivery_check();
--   CREATE TRIGGER shipment_secrets_fixed BEFORE UPDATE OR DELETE ON "shipment_delivery_secrets" FOR EACH ROW EXECUTE FUNCTION shipment_records_fixed();
--   REVOKE SELECT, UPDATE ("status", "failed_attempts", "locked_at") ON "shipment_delivery_secrets" FROM yebo_app;
--   GRANT SELECT ("id", "tenant_id", "shipment_id", "status") ON "shipment_delivery_secrets" TO yebo_app;
--   -- shipments_status(), shipment_packages_guard() y package_consistency_check(): volver a las de la 20261203010000.
--   ALTER TABLE "tenant_settings" DROP CONSTRAINT "tenant_settings_delivery", DROP COLUMN "delivery_pin_operator_limit",
--     DROP COLUMN "pin_reset_four_eyes"; REVOKE UPDATE ("require_recipient_id_on_delivery") ON "tenant_settings" FROM yebo_app;
--   DROP TYPE "delivery_method", "receiver_relationship", "shipment_authorization_kind";
--   -- El valor DELIVERED queda en package_status (PostgreSQL no lo quita); sin uso, no estorba.
--   -- Permisos: quitarlos de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261204010000_fase9_4a_delivery';

-- CreateEnum
CREATE TYPE "delivery_method" AS ENUM ('PIN', 'STANDARD');

-- CreateEnum
CREATE TYPE "receiver_relationship" AS ENUM ('RECIPIENT', 'AUTHORIZED', 'KEY_HOLDER');

-- CreateEnum
CREATE TYPE "shipment_authorization_kind" AS ENUM ('PIN_RESET');

-- AlterEnum
ALTER TYPE "package_status" ADD VALUE 'DELIVERED';

-- AlterTable
ALTER TABLE "tenant_settings" ADD COLUMN     "delivery_pin_operator_limit" INTEGER NOT NULL DEFAULT 10,
ADD COLUMN     "pin_reset_four_eyes" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "shipment_packages" ADD COLUMN     "delivery_id" UUID;

-- CreateTable
CREATE TABLE "shipment_pickup_authorizations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "doc_type" "party_doc_type" NOT NULL,
    "doc_number_ciphertext" BYTEA NOT NULL,
    "doc_number_bidx" BYTEA NOT NULL,
    "given_names" TEXT NOT NULL,
    "last_names" TEXT NOT NULL,
    "key_version" SMALLINT NOT NULL,
    "created_by_kind" "membership_change_actor" NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_kind" "membership_change_actor",
    "revoked_by_id" UUID,

    CONSTRAINT "shipment_pickup_authorizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_pin_attempts" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "secret_id" UUID NOT NULL,
    "actor_kind" "membership_change_actor" NOT NULL,
    "actor_id" UUID NOT NULL,
    "ip" TEXT,
    "success" BOOLEAN NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "delivery_pin_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_authorizations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "kind" "shipment_authorization_kind" NOT NULL,
    "reason" TEXT NOT NULL,
    "requested_by_membership_id" UUID NOT NULL,
    "requested_by_user_id" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),

    CONSTRAINT "shipment_authorizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_approvals" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "authorization_id" UUID NOT NULL,
    "level" SMALLINT NOT NULL,
    "approver_membership_id" UUID NOT NULL,
    "approver_user_id" UUID NOT NULL,
    "approved_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "shipment_approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_pin_resets" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "old_secret_id" UUID NOT NULL,
    "new_secret_id" UUID NOT NULL,
    "authorization_id" UUID,
    "reason" TEXT NOT NULL,
    "performed_by_kind" "membership_change_actor" NOT NULL,
    "performed_by_id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "delivery_pin_resets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "delivery_confirmations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "method" "delivery_method" NOT NULL,
    "relationship" "receiver_relationship" NOT NULL,
    "pickup_authorization_id" UUID,
    "doc_type" "party_doc_type" NOT NULL,
    "doc_number_ciphertext" BYTEA NOT NULL,
    "doc_number_bidx" BYTEA NOT NULL,
    "given_names" TEXT NOT NULL,
    "last_names" TEXT NOT NULL,
    "key_version" SMALLINT NOT NULL,
    "branch_id" UUID NOT NULL,
    "notes" TEXT,
    "delivered_by_kind" "membership_change_actor" NOT NULL,
    "delivered_by_id" UUID NOT NULL,
    "delivered_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "delivery_confirmations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "shipment_pickup_authorizations_tenant_id_shipment_id_idx" ON "shipment_pickup_authorizations"("tenant_id", "shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_pickup_authorizations_tenant_id_id_key" ON "shipment_pickup_authorizations"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "delivery_pin_attempts_tenant_id_shipment_id_idx" ON "delivery_pin_attempts"("tenant_id", "shipment_id");

-- CreateIndex
CREATE INDEX "delivery_pin_attempts_tenant_id_secret_id_idx" ON "delivery_pin_attempts"("tenant_id", "secret_id");

-- CreateIndex
CREATE INDEX "delivery_pin_attempts_tenant_id_actor_id_occurred_at_idx" ON "delivery_pin_attempts"("tenant_id", "actor_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_pin_attempts_tenant_id_id_key" ON "delivery_pin_attempts"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "shipment_authorizations_tenant_id_shipment_id_idx" ON "shipment_authorizations"("tenant_id", "shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_authorizations_tenant_id_id_key" ON "shipment_authorizations"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "shipment_approvals_tenant_id_authorization_id_idx" ON "shipment_approvals"("tenant_id", "authorization_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_approvals_tenant_id_id_key" ON "shipment_approvals"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "delivery_pin_resets_tenant_id_shipment_id_idx" ON "delivery_pin_resets"("tenant_id", "shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_pin_resets_tenant_id_id_key" ON "delivery_pin_resets"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_pin_resets_tenant_id_old_secret_id_key" ON "delivery_pin_resets"("tenant_id", "old_secret_id");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_pin_resets_tenant_id_new_secret_id_key" ON "delivery_pin_resets"("tenant_id", "new_secret_id");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_pin_resets_tenant_id_authorization_id_key" ON "delivery_pin_resets"("tenant_id", "authorization_id");

-- CreateIndex
CREATE INDEX "delivery_confirmations_tenant_id_shipment_id_idx" ON "delivery_confirmations"("tenant_id", "shipment_id");

-- CreateIndex
CREATE INDEX "delivery_confirmations_tenant_id_branch_id_idx" ON "delivery_confirmations"("tenant_id", "branch_id");

-- CreateIndex
CREATE INDEX "delivery_confirmations_tenant_id_pickup_authorization_id_idx" ON "delivery_confirmations"("tenant_id", "pickup_authorization_id");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_confirmations_tenant_id_id_key" ON "delivery_confirmations"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "shipment_packages_tenant_id_delivery_id_idx" ON "shipment_packages"("tenant_id", "delivery_id");

-- AddForeignKey
ALTER TABLE "shipment_packages" ADD CONSTRAINT "shipment_packages_tenant_id_delivery_id_fkey" FOREIGN KEY ("tenant_id", "delivery_id") REFERENCES "delivery_confirmations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_pickup_authorizations" ADD CONSTRAINT "shipment_pickup_authorizations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_pickup_authorizations" ADD CONSTRAINT "shipment_pickup_authorizations_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "delivery_pin_attempts" ADD CONSTRAINT "delivery_pin_attempts_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "delivery_pin_attempts" ADD CONSTRAINT "delivery_pin_attempts_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "delivery_pin_attempts" ADD CONSTRAINT "delivery_pin_attempts_tenant_id_secret_id_fkey" FOREIGN KEY ("tenant_id", "secret_id") REFERENCES "shipment_delivery_secrets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_authorizations" ADD CONSTRAINT "shipment_authorizations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_authorizations" ADD CONSTRAINT "shipment_authorizations_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_approvals" ADD CONSTRAINT "shipment_approvals_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_approvals" ADD CONSTRAINT "shipment_approvals_tenant_id_authorization_id_fkey" FOREIGN KEY ("tenant_id", "authorization_id") REFERENCES "shipment_authorizations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "delivery_pin_resets" ADD CONSTRAINT "delivery_pin_resets_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "delivery_pin_resets" ADD CONSTRAINT "delivery_pin_resets_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "delivery_pin_resets" ADD CONSTRAINT "delivery_pin_resets_tenant_id_old_secret_id_fkey" FOREIGN KEY ("tenant_id", "old_secret_id") REFERENCES "shipment_delivery_secrets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "delivery_pin_resets" ADD CONSTRAINT "delivery_pin_resets_tenant_id_new_secret_id_fkey" FOREIGN KEY ("tenant_id", "new_secret_id") REFERENCES "shipment_delivery_secrets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "delivery_pin_resets" ADD CONSTRAINT "delivery_pin_resets_tenant_id_authorization_id_fkey" FOREIGN KEY ("tenant_id", "authorization_id") REFERENCES "shipment_authorizations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "delivery_confirmations" ADD CONSTRAINT "delivery_confirmations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "delivery_confirmations" ADD CONSTRAINT "delivery_confirmations_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "delivery_confirmations" ADD CONSTRAINT "delivery_confirmations_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "delivery_confirmations" ADD CONSTRAINT "delivery_confirmations_tenant_id_pickup_authorization_id_fkey" FOREIGN KEY ("tenant_id", "pickup_authorization_id") REFERENCES "shipment_pickup_authorizations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ============================================================================
-- Reglas de cada fila
-- ============================================================================
ALTER TABLE "tenant_settings"
  ADD CONSTRAINT "tenant_settings_delivery" CHECK ("delivery_pin_operator_limit" BETWEEN 5 AND 50);
-- Como texto: un valor nuevo de un enum no se usa en la transacción que lo agrega.
ALTER TABLE "shipment_packages"
  ADD CONSTRAINT "shipment_packages_delivered" CHECK (("status"::text = 'DELIVERED') = ("delivery_id" IS NOT NULL));
ALTER TABLE "shipment_pickup_authorizations"
  ADD CONSTRAINT "shipment_pickups_person" CHECK (
    "doc_type" <> 'RUC' AND char_length(btrim("given_names")) BETWEEN 1 AND 80 AND char_length(btrim("last_names")) BETWEEN 1 AND 80),
  ADD CONSTRAINT "shipment_pickups_crypto" CHECK (
    octet_length("doc_number_ciphertext") > 28 AND octet_length("doc_number_bidx") = 32 AND "key_version" >= 1),
  ADD CONSTRAINT "shipment_pickups_revoked" CHECK (num_nonnulls("revoked_at", "revoked_by_kind", "revoked_by_id") IN (0, 3));
ALTER TABLE "delivery_confirmations"
  ADD CONSTRAINT "delivery_confirmations_person" CHECK (
    "doc_type" <> 'RUC' AND char_length(btrim("given_names")) BETWEEN 1 AND 80 AND char_length(btrim("last_names")) BETWEEN 1 AND 80
    AND ("notes" IS NULL OR char_length(btrim("notes")) BETWEEN 2 AND 300)),
  ADD CONSTRAINT "delivery_confirmations_crypto" CHECK (
    octet_length("doc_number_ciphertext") > 28 AND octet_length("doc_number_bidx") = 32 AND "key_version" >= 1),
  ADD CONSTRAINT "delivery_confirmations_relationship" CHECK (
    ("relationship" = 'AUTHORIZED') = ("pickup_authorization_id" IS NOT NULL)
    AND ("relationship" <> 'KEY_HOLDER' OR "method" = 'PIN'));
ALTER TABLE "shipment_authorizations"
  ADD CONSTRAINT "shipment_authorizations_reason" CHECK (char_length(btrim("reason")) BETWEEN 3 AND 300);
ALTER TABLE "shipment_approvals"
  ADD CONSTRAINT "shipment_approvals_window" CHECK (
    "level" BETWEEN 1 AND 2 AND "expires_at" > "approved_at" AND "expires_at" <= "approved_at" + interval '15 minutes');
ALTER TABLE "delivery_pin_resets"
  ADD CONSTRAINT "delivery_pin_resets_row" CHECK (
    "old_secret_id" <> "new_secret_id" AND char_length(btrim("reason")) BETWEEN 3 AND 300);

-- ============================================================================
-- La clave: cambia su estado; el hash, no
-- ============================================================================
DROP TRIGGER shipment_secrets_fixed ON "shipment_delivery_secrets";
CREATE FUNCTION shipment_secrets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - 'status' - 'failed_attempts' - 'locked_at')
       <> (to_jsonb(OLD) - 'status' - 'failed_attempts' - 'locked_at') THEN
    RAISE EXCEPTION 'Una clave de entrega no cambia ni se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (
        ('ACTIVE', 'LOCKED'), ('ACTIVE', 'REPLACED'), ('ACTIVE', 'CONSUMED'), ('LOCKED', 'REPLACED')))
     OR (NEW.failed_attempts <> OLD.failed_attempts
         AND NOT (OLD.status = 'ACTIVE' AND NEW.failed_attempts = OLD.failed_attempts + 1 AND NEW.status IN ('ACTIVE', 'LOCKED'))) THEN
    RAISE EXCEPTION 'Transición de clave no permitida: % → %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_secrets_transition';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipment_secrets_guard BEFORE UPDATE OR DELETE ON "shipment_delivery_secrets"
  FOR EACH ROW EXECUTE FUNCTION shipment_secrets_guard();

-- Al cerrar: los fallos de la clave son los de sus intentos.
CREATE FUNCTION pin_attempts_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE sid uuid;
BEGIN
  IF TG_TABLE_NAME = 'delivery_pin_attempts' THEN sid := NEW.secret_id; ELSE sid := NEW.id; END IF;
  IF EXISTS (SELECT 1 FROM shipment_delivery_secrets k
              WHERE k.tenant_id = NEW.tenant_id AND k.id = sid AND (
                k.shipment_id <> NEW.shipment_id OR k.failed_attempts <> (
                  SELECT count(*) FROM delivery_pin_attempts a
                   WHERE a.tenant_id = k.tenant_id AND a.secret_id = k.id AND NOT a.success))) THEN
    RAISE EXCEPTION 'Los fallos de una clave son los de sus intentos'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_secrets_counted';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER delivery_pin_attempts_counted AFTER INSERT ON "delivery_pin_attempts"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pin_attempts_check();
CREATE CONSTRAINT TRIGGER shipment_secrets_counted AFTER UPDATE ON "shipment_delivery_secrets"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION pin_attempts_check();

-- ============================================================================
-- Registros que solo se agregan
-- ============================================================================
CREATE FUNCTION delivery_records_fixed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Este registro solo se agrega (%)', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER delivery_pin_attempts_fixed BEFORE UPDATE OR DELETE ON "delivery_pin_attempts"
  FOR EACH ROW EXECUTE FUNCTION delivery_records_fixed();
CREATE TRIGGER shipment_approvals_fixed BEFORE UPDATE OR DELETE ON "shipment_approvals"
  FOR EACH ROW EXECUTE FUNCTION delivery_records_fixed();
CREATE TRIGGER delivery_pin_resets_fixed BEFORE UPDATE OR DELETE ON "delivery_pin_resets"
  FOR EACH ROW EXECUTE FUNCTION delivery_records_fixed();
CREATE TRIGGER delivery_confirmations_fixed BEFORE UPDATE OR DELETE ON "delivery_confirmations"
  FOR EACH ROW EXECUTE FUNCTION delivery_records_fixed();

-- Una persona autorizada: solo se revoca, una vez.
CREATE FUNCTION shipment_pickups_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.revoked_at IS NOT NULL
     OR (to_jsonb(NEW) - 'revoked_at' - 'revoked_by_kind' - 'revoked_by_id')
        <> (to_jsonb(OLD) - 'revoked_at' - 'revoked_by_kind' - 'revoked_by_id') THEN
    RAISE EXCEPTION 'Una autorización de recojo solo se revoca, una vez' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipment_pickups_guard BEFORE UPDATE OR DELETE ON "shipment_pickup_authorizations"
  FOR EACH ROW EXECUTE FUNCTION shipment_pickups_guard();

-- Un pedido de aprobación: se consume una vez, con su aprobación vigente.
CREATE FUNCTION shipment_authorizations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL
     OR (to_jsonb(NEW) - 'consumed_at') <> (to_jsonb(OLD) - 'consumed_at') THEN
    RAISE EXCEPTION 'Un pedido de aprobación solo se consume, una vez' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM shipment_approvals a WHERE a.tenant_id = NEW.tenant_id AND a.authorization_id = NEW.id
                    AND a.approved_at <= NEW.consumed_at AND a.expires_at > NEW.consumed_at) THEN
    RAISE EXCEPTION 'Sin una aprobación vigente no se consume'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_authorizations_approved';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipment_authorizations_guard BEFORE UPDATE OR DELETE ON "shipment_authorizations"
  FOR EACH ROW EXECUTE FUNCTION shipment_authorizations_guard();

-- Aprueba otra persona (ni la misma membresía ni el mismo usuario).
CREATE FUNCTION shipment_approvals_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM shipment_authorizations z WHERE z.tenant_id = NEW.tenant_id AND z.id = NEW.authorization_id AND (
        z.consumed_at IS NOT NULL OR z.requested_by_user_id = NEW.approver_user_id
        OR z.requested_by_membership_id = NEW.approver_membership_id)) THEN
    RAISE EXCEPTION 'La aprueba otra persona, antes de consumirse'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_approvals_four_eyes';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipment_approvals_guard BEFORE INSERT ON "shipment_approvals"
  FOR EACH ROW EXECUTE FUNCTION shipment_approvals_guard();

-- Al cerrar: una entrega está pagada, con su clave consumida (o sin clave vigente) y con sus bultos.
CREATE FUNCTION delivery_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM sale_lines l WHERE l.tenant_id = NEW.tenant_id AND l.shipment_id = NEW.shipment_id
                    AND l.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'No se entrega sin cobrar' USING ERRCODE = 'check_violation', CONSTRAINT = 'delivery_paid';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM shipment_packages p WHERE p.tenant_id = NEW.tenant_id AND p.delivery_id = NEW.id
                    AND p.shipment_id = NEW.shipment_id)
     OR EXISTS (SELECT 1 FROM shipment_packages p WHERE p.tenant_id = NEW.tenant_id AND p.delivery_id = NEW.id
                    AND p.shipment_id <> NEW.shipment_id) THEN
    RAISE EXCEPTION 'Una entrega es de bultos de su envío' USING ERRCODE = 'check_violation', CONSTRAINT = 'delivery_packages';
  END IF;
  IF EXISTS (SELECT 1 FROM shipment_delivery_secrets k WHERE k.tenant_id = NEW.tenant_id AND k.shipment_id = NEW.shipment_id
                AND k.status IN ('ACTIVE', 'LOCKED'))
     OR (NEW.method = 'PIN') <> EXISTS (
       SELECT 1 FROM delivery_pin_attempts a JOIN shipment_delivery_secrets k ON k.tenant_id = a.tenant_id AND k.id = a.secret_id
        WHERE a.tenant_id = NEW.tenant_id AND a.shipment_id = NEW.shipment_id AND a.success AND k.status = 'CONSUMED'
          AND a.occurred_at = NEW.delivered_at) THEN
    RAISE EXCEPTION 'Se entrega con la clave verificada, o sin clave vigente'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'delivery_key';
  END IF;
  IF NEW.relationship = 'AUTHORIZED' AND NOT EXISTS (
       SELECT 1 FROM shipment_pickup_authorizations z WHERE z.tenant_id = NEW.tenant_id AND z.id = NEW.pickup_authorization_id
          AND z.shipment_id = NEW.shipment_id AND z.doc_type = NEW.doc_type AND z.doc_number_bidx = NEW.doc_number_bidx
          AND z.revoked_at IS NULL)
     OR NEW.relationship = 'RECIPIENT' AND NOT EXISTS (
       SELECT 1 FROM shipment_parties r WHERE r.tenant_id = NEW.tenant_id AND r.shipment_id = NEW.shipment_id
          AND r.role = 'RECIPIENT' AND r.doc_type = NEW.doc_type AND r.doc_number_bidx = NEW.doc_number_bidx) THEN
    RAISE EXCEPTION 'Quien recoge es el destinatario o alguien autorizado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'delivery_receiver';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER delivery_confirmations_complete AFTER INSERT ON "delivery_confirmations"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION delivery_check();

-- ============================================================================
-- Estados (9.3): con lo entregado
-- ============================================================================
CREATE OR REPLACE FUNCTION shipments_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  n int; missing int; lost int; moving int; arrived int; home int; out int;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Lo registrado al recibir una encomienda no cambia ni se borra (shipments)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (to_jsonb(NEW) - 'status') <> (to_jsonb(OLD) - 'status') THEN
    RAISE EXCEPTION 'Lo registrado al recibir una encomienda no cambia ni se borra (shipments)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- La fila ya está bloqueada: dos traslados a la vez no se pisan.
  SELECT count(*), count(*) FILTER (WHERE p.status = 'MISSING'), count(*) FILTER (WHERE p.status = 'LOST'),
         count(*) FILTER (WHERE p.status = 'IN_TRANSIT'),
         count(*) FILTER (WHERE w.branch_id = NEW.destination_branch_id),
         count(*) FILTER (WHERE w.branch_id = NEW.origin_branch_id),
         count(*) FILTER (WHERE p.status = 'DELIVERED')
    INTO n, missing, lost, moving, arrived, home, out
    FROM shipment_packages p LEFT JOIN warehouses w ON w.tenant_id = p.tenant_id AND w.id = p.current_warehouse_id
   WHERE p.tenant_id = NEW.tenant_id AND p.shipment_id = NEW.id;
  NEW.status := CASE
    WHEN missing > 0 THEN 'INCIDENT'
    WHEN out > 0 AND out + lost = n THEN 'DELIVERED'
    WHEN lost > 0 THEN 'INCIDENT'
    WHEN moving > 0 THEN 'IN_TRANSIT'
    WHEN arrived + out = n THEN 'READY_FOR_PICKUP'
    WHEN arrived + out > 0 THEN 'ARRIVED'
    WHEN home = n THEN 'RECEIVED'
    ELSE 'IN_WAREHOUSE'
  END::shipment_status;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION shipment_packages_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - 'status' - 'current_warehouse_id' - 'delivery_id' - 'length_cm' - 'width_cm' - 'height_cm')
      <> (to_jsonb(OLD) - 'status' - 'current_warehouse_id' - 'delivery_id' - 'length_cm' - 'width_cm' - 'height_cm')
     OR OLD.delivery_id IS NOT NULL
     OR (OLD.length_cm IS NOT NULL AND (NEW.length_cm, NEW.width_cm, NEW.height_cm)
          IS DISTINCT FROM (OLD.length_cm, OLD.width_cm, OLD.height_cm)) THEN
    RAISE EXCEPTION 'Lo registrado al recibir una encomienda no cambia ni se borra (shipment_packages)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION package_consistency_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  pid uuid; tid uuid;
  p shipment_packages%ROWTYPE;
  o record;
  place uuid;
BEGIN
  IF TG_TABLE_NAME = 'shipment_packages' THEN pid := NEW.id; tid := NEW.tenant_id;
  ELSIF TG_OP = 'DELETE' THEN pid := OLD.package_id; tid := OLD.tenant_id;
  ELSE pid := NEW.package_id; tid := NEW.tenant_id;
  END IF;
  SELECT * INTO p FROM shipment_packages WHERE tenant_id = tid AND id = pid;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT i.status AS item, t.status AS transfer, t.origin_warehouse_id AS origin INTO o
    FROM shipment_transfer_items i JOIN shipment_transfers t ON t.tenant_id = i.tenant_id AND t.id = i.transfer_id
   WHERE i.tenant_id = tid AND i.package_id = pid AND i.closed_at IS NULL;
  IF NOT FOUND THEN
    IF p.status = 'STORED' THEN
      SELECT t.destination_warehouse_id INTO place
        FROM shipment_transfer_items i JOIN shipment_transfers t ON t.tenant_id = i.tenant_id AND t.id = i.transfer_id
       WHERE i.tenant_id = tid AND i.package_id = pid AND i.received_at IS NOT NULL
       ORDER BY i.received_at DESC LIMIT 1;
      IF place IS NULL THEN
        SELECT w.id INTO place FROM shipments s
          JOIN warehouses w ON w.tenant_id = s.tenant_id AND w.branch_id = s.origin_branch_id AND w.kind = 'AGENCY'
         WHERE s.tenant_id = tid AND s.id = p.shipment_id;
      END IF;
      IF p.current_warehouse_id IS NOT DISTINCT FROM place THEN RETURN NULL; END IF;
    ELSIF p.status IN ('LOST', 'DELIVERED') THEN RETURN NULL;
    END IF;
  ELSIF o.item = 'PENDING' AND o.transfer IN ('DRAFT', 'READY') THEN
    IF p.status = 'STORED' AND p.current_warehouse_id = o.origin THEN RETURN NULL; END IF;
  ELSIF o.item = 'PENDING' AND o.transfer = 'IN_TRANSIT' THEN
    IF p.status = 'IN_TRANSIT' THEN RETURN NULL; END IF;
  ELSIF o.item = 'MISSING' THEN
    IF p.status = 'MISSING' THEN RETURN NULL; END IF;
  END IF;
  RAISE EXCEPTION 'El bulto no está donde dicen sus traslados'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_packages_consistent';
END $$;

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "shipment_pickup_authorizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipment_pickup_authorizations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipment_pickup_authorizations"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "delivery_pin_attempts" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "delivery_pin_attempts" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "delivery_pin_attempts"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "shipment_authorizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipment_authorizations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipment_authorizations"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "shipment_approvals" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipment_approvals" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipment_approvals"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "delivery_pin_resets" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "delivery_pin_resets" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "delivery_pin_resets"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "delivery_confirmations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "delivery_confirmations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "delivery_confirmations"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034)
-- ============================================================================
GRANT SELECT, INSERT ON "shipment_pickup_authorizations", "delivery_pin_attempts", "shipment_authorizations", "shipment_approvals", "delivery_pin_resets", "delivery_confirmations" TO yebo_app;
GRANT UPDATE ("revoked_at", "revoked_by_kind", "revoked_by_id") ON "shipment_pickup_authorizations" TO yebo_app;
GRANT UPDATE ("consumed_at") ON "shipment_authorizations" TO yebo_app;
GRANT UPDATE ("delivery_id") ON "shipment_packages" TO yebo_app;
REVOKE SELECT ("id", "tenant_id", "shipment_id", "status") ON "shipment_delivery_secrets" FROM yebo_app;
GRANT SELECT ON "shipment_delivery_secrets" TO yebo_app;
GRANT UPDATE ("status", "failed_attempts", "locked_at") ON "shipment_delivery_secrets" TO yebo_app;
GRANT UPDATE ("require_recipient_id_on_delivery", "delivery_pin_operator_limit", "pin_reset_four_eyes") ON "tenant_settings" TO yebo_app;

-- ============================================================================
-- Permisos shipments.deliver y shipments.pin.reset (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'shipments.deliver', 'PARCELS',
   'Entregar encomiendas, cobrar el pago en destino y registrar a quién autoriza el remitente', false, now()),
  (gen_random_uuid(), 'shipments.pin.reset', 'PARCELS',
   'Reemplazar la clave de entrega a pedido del remitente, o aprobar su reemplazo', true, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET
  "permission_codes" = "permission_codes"
    || ARRAY(SELECT c FROM unnest(ARRAY['shipments.deliver', 'shipments.pin.reset']) c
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
       WHERE p.code IN ('shipments.deliver', 'shipments.pin.reset')
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
