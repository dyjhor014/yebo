-- Fase 9.4b · Excepciones de la entrega (shipments.md §1.5b y §1.6; plan de la Fase 9: F9-Q11, Q13, Q14, P53 y P57).
--   Entrega excepcional sin clave: apagada por defecto, con motivo, uno o dos aprobadores y la evidencia que exija la empresa.
--   shipment_evidence: fotos privadas (documento, foto o firma) de una entrega, una incidencia o un pedido excepcional.
--   Devolución al remitente: delivery_confirmations.method = RETURN; los bultos quedan RETURNED.
--   shipment_cancellations: anula una recepción equivocada que no salió de su sucursal; su venta se anula.
--   tenant_settings.uncollected_days: aviso de no recogidas. La clave queda VOIDED si no hizo falta.
--   Permisos shipments.deliver.exceptional.approve, shipments.return y shipments.cancel (plantilla Administrador).
--
-- Reversión (como yebo_owner; se pierden la evidencia, las devoluciones, las entregas excepcionales y las anulaciones; antes:
--   sus bultos RETURNED y CANCELLED vuelven a STORED en su almacén, sus claves VOIDED a LOCKED, y se borran sus filas de
--   delivery_confirmations, de shipment_authorizations con sus aprobaciones, y los file_assets SHIPMENT_EVIDENCE):
--   DROP TRIGGER sale_lines_shipment_open ON "sale_lines"; DROP TRIGGER shipment_secrets_voided ON "shipment_delivery_secrets";
--   DROP TRIGGER shipment_authorizations_insert_guard ON "shipment_authorizations";
--   DROP TABLE "shipment_evidence", "shipment_cancellations";
--   DROP FUNCTION sale_lines_shipment_open(), shipment_secrets_voided_check(), shipment_authorizations_insert_guard(),
--     shipment_evidence_guard(), shipment_cancellation_check();
--   ALTER TABLE "shipment_packages" DROP CONSTRAINT "shipment_packages_delivered";
--   ALTER TABLE "delivery_confirmations" DROP CONSTRAINT "delivery_confirmations_relationship", DROP COLUMN "authorization_id";
--   ALTER TABLE "shipment_authorizations" DROP COLUMN "reason_code", DROP COLUMN "required_approvals", DROP COLUMN "ip";
--   ALTER TABLE "shipment_approvals" DROP COLUMN "ip";
--   ALTER TABLE "tenant_settings" DROP CONSTRAINT "tenant_settings_exceptional", DROP COLUMN "uncollected_days";
--   REVOKE UPDATE ("exceptional_delivery_enabled", "exceptional_delivery_second_approval_threshold",
--     "exceptional_delivery_required_evidence") ON "tenant_settings" FROM yebo_app;
--   DROP TYPE "shipment_evidence_kind", "exceptional_reason_code";
--   -- shipment_packages_delivered, delivery_confirmations_relationship y las funciones shipment_authorizations_guard(),
--   -- shipment_approvals_guard(), shipment_secrets_guard(), delivery_check(), shipments_status(), shipment_packages_guard() y
--   -- package_consistency_check(): volver a las de la 20261204010000_fase9_4a_delivery; file_assets_kind_rules, a la de la
--   -- 20261123010000_fase7_e1_equipment_inspections.
--   -- Los valores nuevos de los enum quedan sin uso (PostgreSQL no los quita).
--   -- Permisos: quitarlos de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261205010000_fase9_4b_exceptions';

-- CreateEnum
CREATE TYPE "exceptional_reason_code" AS ENUM ('SENDER_UNREACHABLE', 'SENDER_CANNOT_ATTEND', 'OTHER');

-- CreateEnum
CREATE TYPE "shipment_evidence_kind" AS ENUM ('DOCUMENT', 'PHOTO', 'SIGNATURE');

-- AlterEnum
ALTER TYPE "file_asset_kind" ADD VALUE IF NOT EXISTS 'SHIPMENT_EVIDENCE';

-- AlterEnum
ALTER TYPE "pii_field" ADD VALUE IF NOT EXISTS 'EVIDENCE';

-- AlterEnum
ALTER TYPE "delivery_secret_status" ADD VALUE IF NOT EXISTS 'VOIDED';

-- AlterEnum
ALTER TYPE "package_status" ADD VALUE IF NOT EXISTS 'RETURNED';
ALTER TYPE "package_status" ADD VALUE IF NOT EXISTS 'CANCELLED';

-- AlterEnum
ALTER TYPE "delivery_method" ADD VALUE IF NOT EXISTS 'EXCEPTIONAL';
ALTER TYPE "delivery_method" ADD VALUE IF NOT EXISTS 'RETURN';

-- AlterEnum
ALTER TYPE "receiver_relationship" ADD VALUE IF NOT EXISTS 'SENDER';
ALTER TYPE "receiver_relationship" ADD VALUE IF NOT EXISTS 'SENDER_AGENT';

-- AlterEnum
ALTER TYPE "shipment_authorization_kind" ADD VALUE IF NOT EXISTS 'EXCEPTIONAL_DELIVERY';

-- AlterTable
ALTER TABLE "tenant_settings" ADD COLUMN     "uncollected_days" SMALLINT;

-- AlterTable
ALTER TABLE "shipment_authorizations" ADD COLUMN     "ip" TEXT,
ADD COLUMN     "reason_code" "exceptional_reason_code",
ADD COLUMN     "required_approvals" SMALLINT NOT NULL DEFAULT 1;

-- AlterTable
ALTER TABLE "shipment_approvals" ADD COLUMN     "ip" TEXT;

-- AlterTable
ALTER TABLE "delivery_confirmations" ADD COLUMN     "authorization_id" UUID;

-- CreateTable
CREATE TABLE "shipment_evidence" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "kind" "shipment_evidence_kind" NOT NULL,
    "delivery_id" UUID,
    "incident_id" UUID,
    "authorization_id" UUID,
    "file_asset_id" UUID NOT NULL,
    "created_by_kind" "membership_change_actor" NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "shipment_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_cancellations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "cancelled_by_kind" "membership_change_actor" NOT NULL,
    "cancelled_by_id" UUID NOT NULL,
    "cancelled_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "shipment_cancellations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "shipment_evidence_tenant_id_shipment_id_idx" ON "shipment_evidence"("tenant_id", "shipment_id");

-- CreateIndex
CREATE INDEX "shipment_evidence_tenant_id_delivery_id_idx" ON "shipment_evidence"("tenant_id", "delivery_id");

-- CreateIndex
CREATE INDEX "shipment_evidence_tenant_id_incident_id_idx" ON "shipment_evidence"("tenant_id", "incident_id");

-- CreateIndex
CREATE INDEX "shipment_evidence_tenant_id_authorization_id_idx" ON "shipment_evidence"("tenant_id", "authorization_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_evidence_tenant_id_id_key" ON "shipment_evidence"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_evidence_tenant_id_file_asset_id_key" ON "shipment_evidence"("tenant_id", "file_asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_cancellations_tenant_id_id_key" ON "shipment_cancellations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_cancellations_tenant_id_shipment_id_key" ON "shipment_cancellations"("tenant_id", "shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "delivery_confirmations_tenant_id_authorization_id_key" ON "delivery_confirmations"("tenant_id", "authorization_id");

-- AddForeignKey
ALTER TABLE "delivery_confirmations" ADD CONSTRAINT "delivery_confirmations_tenant_id_authorization_id_fkey" FOREIGN KEY ("tenant_id", "authorization_id") REFERENCES "shipment_authorizations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_evidence" ADD CONSTRAINT "shipment_evidence_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_evidence" ADD CONSTRAINT "shipment_evidence_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_evidence" ADD CONSTRAINT "shipment_evidence_tenant_id_delivery_id_fkey" FOREIGN KEY ("tenant_id", "delivery_id") REFERENCES "delivery_confirmations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_evidence" ADD CONSTRAINT "shipment_evidence_tenant_id_incident_id_fkey" FOREIGN KEY ("tenant_id", "incident_id") REFERENCES "shipment_incidents"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_evidence" ADD CONSTRAINT "shipment_evidence_tenant_id_authorization_id_fkey" FOREIGN KEY ("tenant_id", "authorization_id") REFERENCES "shipment_authorizations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_evidence" ADD CONSTRAINT "shipment_evidence_tenant_id_file_asset_id_fkey" FOREIGN KEY ("tenant_id", "file_asset_id") REFERENCES "file_assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_cancellations" ADD CONSTRAINT "shipment_cancellations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_cancellations" ADD CONSTRAINT "shipment_cancellations_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ============================================================================
-- Reglas de cada fila (los valores nuevos de un enum, como texto: no se usan en la transacción que los agrega)
-- ============================================================================
ALTER TABLE "file_assets" DROP CONSTRAINT "file_assets_kind_rules";
ALTER TABLE "file_assets"
  ADD CONSTRAINT "file_assets_kind_rules" CHECK (CASE "kind"::text
    WHEN 'VEHICLE_DOCUMENT' THEN "visibility" = 'PRIVATE' AND "mime" IN ('application/pdf', 'image/jpeg', 'image/png')
    WHEN 'INSPECTION_EVIDENCE' THEN "visibility" = 'PRIVATE' AND "mime" = 'image/jpeg' AND "size_bytes" <= 5242880
    WHEN 'SHIPMENT_EVIDENCE' THEN "visibility" = 'PRIVATE' AND "mime" = 'image/jpeg' AND "size_bytes" <= 5242880
    ELSE "visibility" = 'PUBLIC' AND "mime" <> 'application/pdf' AND "size_bytes" <= 5242880 END);
ALTER TABLE "tenant_settings"
  ADD CONSTRAINT "tenant_settings_exceptional" CHECK (
    ("exceptional_delivery_second_approval_threshold" IS NULL OR "exceptional_delivery_second_approval_threshold" > 0)
    AND ("uncollected_days" IS NULL OR "uncollected_days" BETWEEN 1 AND 365)
    AND "exceptional_delivery_required_evidence" <@ ARRAY['DOCUMENT', 'PHOTO', 'SIGNATURE']::text[]);
ALTER TABLE "shipment_authorizations"
  ADD CONSTRAINT "shipment_authorizations_exceptional" CHECK (
    ("kind"::text = 'EXCEPTIONAL_DELIVERY') = ("reason_code" IS NOT NULL)
    AND ("kind"::text = 'EXCEPTIONAL_DELIVERY' OR "required_approvals" = 1)
    AND ("kind"::text <> 'EXCEPTIONAL_DELIVERY' OR char_length(btrim("reason")) >= 20)
    AND "required_approvals" BETWEEN 1 AND 2);
ALTER TABLE "delivery_confirmations" DROP CONSTRAINT "delivery_confirmations_relationship";
ALTER TABLE "delivery_confirmations"
  ADD CONSTRAINT "delivery_confirmations_relationship" CHECK (
    ("relationship" = 'AUTHORIZED') = ("pickup_authorization_id" IS NOT NULL)
    AND ("relationship" <> 'KEY_HOLDER' OR "method" = 'PIN')
    AND ("method"::text = 'RETURN') = ("relationship"::text IN ('SENDER', 'SENDER_AGENT'))
    AND ("method"::text <> 'RETURN' OR char_length(btrim("notes")) >= 3 AND "notes" IS NOT NULL)
    AND ("method"::text = 'EXCEPTIONAL') = ("authorization_id" IS NOT NULL)
    AND ("method"::text <> 'EXCEPTIONAL' OR "relationship" = 'RECIPIENT'));
ALTER TABLE "shipment_packages" DROP CONSTRAINT "shipment_packages_delivered";
ALTER TABLE "shipment_packages"
  ADD CONSTRAINT "shipment_packages_delivered" CHECK (("status"::text IN ('DELIVERED', 'RETURNED')) = ("delivery_id" IS NOT NULL));
ALTER TABLE "shipment_cancellations"
  ADD CONSTRAINT "shipment_cancellations_reason" CHECK (char_length(btrim("reason")) BETWEEN 3 AND 300);
ALTER TABLE "shipment_evidence"
  ADD CONSTRAINT "shipment_evidence_target" CHECK (num_nonnulls("delivery_id", "incident_id", "authorization_id") = 1),
  ADD CONSTRAINT "shipment_evidence_incident" CHECK ("incident_id" IS NULL OR "kind" = 'PHOTO');

-- ============================================================================
-- Evidencia y anulación: solo se agregan
-- ============================================================================
CREATE TRIGGER shipment_evidence_fixed BEFORE UPDATE OR DELETE ON "shipment_evidence"
  FOR EACH ROW EXECUTE FUNCTION delivery_records_fixed();
CREATE TRIGGER shipment_cancellations_fixed BEFORE UPDATE OR DELETE ON "shipment_cancellations"
  FOR EACH ROW EXECUTE FUNCTION delivery_records_fixed();

-- La evidencia es de una entrega, incidencia o pedido (sin usar) de su envío, y su archivo es una foto de evidencia.
CREATE FUNCTION shipment_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM file_assets f WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.file_asset_id
                    AND f.kind = 'SHIPMENT_EVIDENCE' AND f.status = 'READY')
     OR NOT EXISTS (
       SELECT 1 FROM delivery_confirmations d WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.delivery_id
          AND d.shipment_id = NEW.shipment_id
       UNION ALL
       SELECT 1 FROM shipment_incidents i WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.incident_id
          AND i.shipment_id = NEW.shipment_id
       UNION ALL
       SELECT 1 FROM shipment_authorizations z WHERE z.tenant_id = NEW.tenant_id AND z.id = NEW.authorization_id
          AND z.shipment_id = NEW.shipment_id AND z.kind = 'EXCEPTIONAL_DELIVERY' AND z.consumed_at IS NULL) THEN
    RAISE EXCEPTION 'La evidencia es de su envío'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_evidence_of_shipment';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipment_evidence_guard BEFORE INSERT ON "shipment_evidence"
  FOR EACH ROW EXECUTE FUNCTION shipment_evidence_guard();

-- ============================================================================
-- Aprobaciones (9.4a), con la entrega excepcional
-- ============================================================================
-- El pedido excepcional: con la regla encendida y con las aprobaciones que pide el valor declarado.
CREATE FUNCTION shipment_authorizations_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.kind = 'EXCEPTIONAL_DELIVERY' AND NOT EXISTS (
       SELECT 1 FROM tenant_settings t JOIN shipments s ON s.tenant_id = t.tenant_id AND s.id = NEW.shipment_id
        WHERE t.tenant_id = NEW.tenant_id AND t.exceptional_delivery_enabled
          AND NEW.required_approvals = CASE
            WHEN s.declared_value >= t.exceptional_delivery_second_approval_threshold THEN 2 ELSE 1 END) THEN
    RAISE EXCEPTION 'La entrega excepcional no está permitida con esas aprobaciones'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_authorizations_enabled';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipment_authorizations_insert_guard BEFORE INSERT ON "shipment_authorizations"
  FOR EACH ROW EXECUTE FUNCTION shipment_authorizations_insert_guard();

-- Se consume una vez, con todas sus aprobaciones vigentes.
CREATE OR REPLACE FUNCTION shipment_authorizations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR OLD.consumed_at IS NOT NULL OR NEW.consumed_at IS NULL
     OR (to_jsonb(NEW) - 'consumed_at') <> (to_jsonb(OLD) - 'consumed_at') THEN
    RAISE EXCEPTION 'Un pedido de aprobación solo se consume, una vez' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (SELECT count(DISTINCT a.level) FROM shipment_approvals a
       WHERE a.tenant_id = NEW.tenant_id AND a.authorization_id = NEW.id AND a.level <= NEW.required_approvals
         AND a.approved_at <= NEW.consumed_at AND a.expires_at > NEW.consumed_at) < NEW.required_approvals THEN
    RAISE EXCEPTION 'Sin una aprobación vigente no se consume'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_authorizations_approved';
  END IF;
  RETURN NEW;
END $$;
-- Aprueba otra persona, y la segunda aprobación es de otra más.
CREATE OR REPLACE FUNCTION shipment_approvals_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- El pedido, bloqueado: dos aprobaciones a la vez no se saltan la regla.
  PERFORM 1 FROM shipment_authorizations z WHERE z.tenant_id = NEW.tenant_id AND z.id = NEW.authorization_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM shipment_authorizations z WHERE z.tenant_id = NEW.tenant_id AND z.id = NEW.authorization_id AND (
        z.consumed_at IS NOT NULL OR z.requested_by_user_id = NEW.approver_user_id
        OR z.requested_by_membership_id = NEW.approver_membership_id OR NEW.level > z.required_approvals))
     OR EXISTS (SELECT 1 FROM shipment_approvals a WHERE a.tenant_id = NEW.tenant_id AND a.authorization_id = NEW.authorization_id
                   AND a.level <> NEW.level
                   AND (a.approver_user_id = NEW.approver_user_id OR a.approver_membership_id = NEW.approver_membership_id)) THEN
    RAISE EXCEPTION 'La aprueba otra persona, antes de consumirse'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_approvals_four_eyes';
  END IF;
  RETURN NEW;
END $$;

-- ============================================================================
-- La clave: también se deja sin efecto, solo con una entrega excepcional, una devolución o una anulación
-- ============================================================================
CREATE OR REPLACE FUNCTION shipment_secrets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - 'status' - 'failed_attempts' - 'locked_at')
       <> (to_jsonb(OLD) - 'status' - 'failed_attempts' - 'locked_at') THEN
    RAISE EXCEPTION 'Una clave de entrega no cambia ni se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (
        ('ACTIVE', 'LOCKED'), ('ACTIVE', 'REPLACED'), ('ACTIVE', 'CONSUMED'), ('LOCKED', 'REPLACED'),
        ('ACTIVE', 'VOIDED'), ('LOCKED', 'VOIDED')))
     OR (NEW.failed_attempts <> OLD.failed_attempts
         AND NOT (OLD.status = 'ACTIVE' AND NEW.failed_attempts = OLD.failed_attempts + 1 AND NEW.status IN ('ACTIVE', 'LOCKED'))) THEN
    RAISE EXCEPTION 'Transición de clave no permitida: % → %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_secrets_transition';
  END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION shipment_secrets_voided_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status = 'VOIDED' AND NOT EXISTS (
       SELECT 1 FROM delivery_confirmations d WHERE d.tenant_id = NEW.tenant_id AND d.shipment_id = NEW.shipment_id
          AND d.method IN ('EXCEPTIONAL', 'RETURN')
       UNION ALL
       SELECT 1 FROM shipment_cancellations c WHERE c.tenant_id = NEW.tenant_id AND c.shipment_id = NEW.shipment_id) THEN
    RAISE EXCEPTION 'Una clave queda sin efecto solo con una entrega excepcional, una devolución o una anulación'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_secrets_voided';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER shipment_secrets_voided AFTER UPDATE ON "shipment_delivery_secrets"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shipment_secrets_voided_check();

-- ============================================================================
-- Al cerrar: cada forma de entrega, y la anulación
-- ============================================================================
CREATE OR REPLACE FUNCTION delivery_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.method <> 'RETURN' AND NOT EXISTS (
       SELECT 1 FROM sale_lines l WHERE l.tenant_id = NEW.tenant_id AND l.shipment_id = NEW.shipment_id AND l.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'No se entrega sin cobrar' USING ERRCODE = 'check_violation', CONSTRAINT = 'delivery_paid';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM shipment_packages p WHERE p.tenant_id = NEW.tenant_id AND p.delivery_id = NEW.id
                    AND p.shipment_id = NEW.shipment_id)
     OR EXISTS (SELECT 1 FROM shipment_packages p WHERE p.tenant_id = NEW.tenant_id AND p.delivery_id = NEW.id
                    AND (p.shipment_id <> NEW.shipment_id
                         OR (p.status = 'RETURNED') <> (NEW.method = 'RETURN'))) THEN
    RAISE EXCEPTION 'Una entrega es de bultos de su envío' USING ERRCODE = 'check_violation', CONSTRAINT = 'delivery_packages';
  END IF;
  IF EXISTS (SELECT 1 FROM shipment_delivery_secrets k WHERE k.tenant_id = NEW.tenant_id AND k.shipment_id = NEW.shipment_id
                AND k.status IN ('ACTIVE', 'LOCKED'))
     OR (NEW.method = 'PIN') <> EXISTS (
       SELECT 1 FROM delivery_pin_attempts a JOIN shipment_delivery_secrets k ON k.tenant_id = a.tenant_id AND k.id = a.secret_id
        WHERE a.tenant_id = NEW.tenant_id AND a.shipment_id = NEW.shipment_id AND a.success AND k.status = 'CONSUMED'
          AND a.occurred_at = NEW.delivered_at)
     OR (NEW.method = 'EXCEPTIONAL' AND NOT EXISTS (
       SELECT 1 FROM shipment_delivery_secrets k WHERE k.tenant_id = NEW.tenant_id AND k.shipment_id = NEW.shipment_id
          AND k.status = 'VOIDED')) THEN
    RAISE EXCEPTION 'Se entrega con la clave verificada, o sin clave vigente'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'delivery_key';
  END IF;
  -- La entrega excepcional la hace quien la pidió, con el pedido consumido en el mismo momento.
  IF NEW.method = 'EXCEPTIONAL' AND NOT EXISTS (
       SELECT 1 FROM shipment_authorizations z WHERE z.tenant_id = NEW.tenant_id AND z.id = NEW.authorization_id
          AND z.shipment_id = NEW.shipment_id AND z.kind = 'EXCEPTIONAL_DELIVERY' AND z.consumed_at = NEW.delivered_at
          AND NEW.delivered_by_kind = 'MEMBERSHIP' AND z.requested_by_membership_id = NEW.delivered_by_id) THEN
    RAISE EXCEPTION 'La entrega excepcional usa su pedido aprobado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'delivery_exceptional';
  END IF;
  IF NEW.relationship = 'AUTHORIZED' AND NOT EXISTS (
       SELECT 1 FROM shipment_pickup_authorizations z WHERE z.tenant_id = NEW.tenant_id AND z.id = NEW.pickup_authorization_id
          AND z.shipment_id = NEW.shipment_id AND z.doc_type = NEW.doc_type AND z.doc_number_bidx = NEW.doc_number_bidx
          AND z.revoked_at IS NULL)
     OR NEW.relationship IN ('RECIPIENT', 'SENDER') AND NOT EXISTS (
       SELECT 1 FROM shipment_parties r WHERE r.tenant_id = NEW.tenant_id AND r.shipment_id = NEW.shipment_id
          AND r.role::text = NEW.relationship::text AND r.doc_type = NEW.doc_type AND r.doc_number_bidx = NEW.doc_number_bidx)
     OR NEW.relationship = 'SENDER_AGENT' AND NOT EXISTS (
       SELECT 1 FROM shipment_parties r WHERE r.tenant_id = NEW.tenant_id AND r.shipment_id = NEW.shipment_id
          AND r.role = 'SENDER' AND r.doc_type = 'RUC') THEN
    RAISE EXCEPTION 'Quien recoge es el destinatario o alguien autorizado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'delivery_receiver';
  END IF;
  RETURN NULL;
END $$;

-- Anulada: todos sus bultos, sin venta vigente, sin clave vigente y sin haber salido nunca de su sucursal.
CREATE FUNCTION shipment_cancellation_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM shipment_packages p WHERE p.tenant_id = NEW.tenant_id AND p.shipment_id = NEW.shipment_id
                AND p.status <> 'CANCELLED')
     OR EXISTS (SELECT 1 FROM sale_lines l WHERE l.tenant_id = NEW.tenant_id AND l.shipment_id = NEW.shipment_id
                   AND l.status = 'ACTIVE')
     OR EXISTS (SELECT 1 FROM shipment_delivery_secrets k WHERE k.tenant_id = NEW.tenant_id AND k.shipment_id = NEW.shipment_id
                   AND k.status IN ('ACTIVE', 'LOCKED'))
     OR EXISTS (SELECT 1 FROM shipment_transfer_items i JOIN shipment_packages p ON p.tenant_id = i.tenant_id AND p.id = i.package_id
                 WHERE p.tenant_id = NEW.tenant_id AND p.shipment_id = NEW.shipment_id AND i.status <> 'CANCELLED') THEN
    RAISE EXCEPTION 'Se anula completa, sin venta ni clave vigentes y sin haberse trasladado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_cancellations_complete';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER shipment_cancellations_complete AFTER INSERT ON "shipment_cancellations"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION shipment_cancellation_check();

-- ============================================================================
-- Estados (9.3 y 9.4a): con lo devuelto y lo anulado
-- ============================================================================
CREATE OR REPLACE FUNCTION shipments_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  n int; missing int; lost int; moving int; arrived int; home int; out int; back int; void int;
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
         count(*) FILTER (WHERE p.status = 'DELIVERED'), count(*) FILTER (WHERE p.status = 'RETURNED'),
         count(*) FILTER (WHERE p.status = 'CANCELLED')
    INTO n, missing, lost, moving, arrived, home, out, back, void
    FROM shipment_packages p LEFT JOIN warehouses w ON w.tenant_id = p.tenant_id AND w.id = p.current_warehouse_id
   WHERE p.tenant_id = NEW.tenant_id AND p.shipment_id = NEW.id;
  NEW.status := CASE
    WHEN void = n THEN 'CANCELLED'
    WHEN missing > 0 THEN 'INCIDENT'
    WHEN out > 0 AND out + back + lost = n THEN 'DELIVERED'
    WHEN back > 0 AND back + lost = n THEN 'RETURNED'
    WHEN lost > 0 THEN 'INCIDENT'
    WHEN moving > 0 THEN 'IN_TRANSIT'
    WHEN arrived + out + back = n THEN 'READY_FOR_PICKUP'
    WHEN arrived + out + back > 0 THEN 'ARRIVED'
    WHEN home = n THEN 'RECEIVED'
    ELSE 'IN_WAREHOUSE'
  END::shipment_status;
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
    ELSIF p.status IN ('LOST', 'DELIVERED', 'RETURNED') THEN RETURN NULL;
    ELSIF p.status = 'CANCELLED' AND EXISTS (SELECT 1 FROM shipment_cancellations c
                                              WHERE c.tenant_id = tid AND c.shipment_id = p.shipment_id) THEN RETURN NULL;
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
-- Lo entregado, lo devuelto y lo anulado ya no cambia.
CREATE OR REPLACE FUNCTION shipment_packages_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - 'status' - 'current_warehouse_id' - 'delivery_id' - 'length_cm' - 'width_cm' - 'height_cm')
      <> (to_jsonb(OLD) - 'status' - 'current_warehouse_id' - 'delivery_id' - 'length_cm' - 'width_cm' - 'height_cm')
     OR OLD.delivery_id IS NOT NULL OR OLD.status = 'CANCELLED'
     OR (OLD.length_cm IS NOT NULL AND (NEW.length_cm, NEW.width_cm, NEW.height_cm)
          IS DISTINCT FROM (OLD.length_cm, OLD.width_cm, OLD.height_cm)) THEN
    RAISE EXCEPTION 'Lo registrado al recibir una encomienda no cambia ni se borra (shipment_packages)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
-- Lo devuelto o anulado ya no se cobra.
CREATE FUNCTION sale_lines_shipment_open() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.shipment_id IS NOT NULL AND EXISTS (
       SELECT 1 FROM shipments s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.shipment_id
          AND s.status IN ('RETURNED', 'CANCELLED')) THEN
    RAISE EXCEPTION 'Una encomienda devuelta o anulada no se cobra'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_lines_shipment_open';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER sale_lines_shipment_open BEFORE INSERT ON "sale_lines"
  FOR EACH ROW EXECUTE FUNCTION sale_lines_shipment_open();

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "shipment_evidence" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipment_evidence" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipment_evidence"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "shipment_cancellations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipment_cancellations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipment_cancellations"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034)
-- ============================================================================
GRANT SELECT, INSERT ON "shipment_evidence", "shipment_cancellations" TO yebo_app;
GRANT UPDATE ("exceptional_delivery_enabled", "exceptional_delivery_second_approval_threshold", "exceptional_delivery_required_evidence",
              "uncollected_days") ON "tenant_settings" TO yebo_app;

-- ============================================================================
-- Permisos de la 9.4b (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'shipments.deliver.exceptional.approve', 'PARCELS',
   'Aprobar la entrega excepcional de una encomienda sin su clave', true, now()),
  (gen_random_uuid(), 'shipments.return', 'PARCELS', 'Devolver una encomienda a su remitente', true, now()),
  (gen_random_uuid(), 'shipments.cancel', 'PARCELS',
   'Anular la recepción de una encomienda que no ha salido de su sucursal', true, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET
  "permission_codes" = "permission_codes"
    || ARRAY(SELECT c FROM unnest(ARRAY['shipments.deliver.exceptional.approve', 'shipments.return', 'shipments.cancel']) c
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
       WHERE p.code IN ('shipments.deliver.exceptional.approve', 'shipments.return', 'shipments.cancel')
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
