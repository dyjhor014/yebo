-- Fase 10.3c · Anulación con devolución y manifiesto de la carga (data-dictionary §10 y §11; plan de la Fase 10: F10-Q14
-- y F10-Q15).
--   cargo_cancellations: una por pedido contratado que se anula antes de cargar (CONTRACTED o SCHEDULED, ningún renglón
--     cargado), con su motivo, lo cobrado al anular y lo que se devuelve (lo decide quien tiene cargo.refund, de 0 a lo
--     cobrado; sin penalidades calculadas). El dinero sale con la caja (Fase 11). Solo se agrega.
--   cargo_orders: CONTRACTED o SCHEDULED → CANCELLED; un pedido contratado y anulado tiene su anulación, ninguna línea de
--     venta activa ni asignaciones activas (esto último ya lo exige cargo_assignment_consistency_check).
--   manifests: el tipo CARGO (carga y vehículos de un viaje o de una parada), con cargo_line_count; el de pasajeros no
--     cambia. El contenido, cifrado como el de la 8.5.
--   personal_data_access_logs: cargo_order_party_id (remitente o consignatario de un pedido de carga): el manifiesto deja
--     una fila por persona listada.
--   Permisos cargo.refund y cargo.manifest (sensibles), en la plantilla Administrador.
--
-- Reversión (como yebo_owner; se pierden las anulaciones con devolución y los manifiestos de carga; antes, desactivar
-- FORCE RLS o ir tenant a tenant):
--   DELETE FROM "manifests" WHERE "type"::text = 'CARGO';  -- con manifests_guard desactivado (el valor del enum queda)
--   DELETE FROM "personal_data_access_logs" WHERE "cargo_order_party_id" IS NOT NULL;  -- con su trigger desactivado
--   ALTER TABLE "personal_data_access_logs" DROP CONSTRAINT "personal_data_access_logs_subject",
--     DROP COLUMN "cargo_order_party_id",
--     ADD CONSTRAINT "personal_data_access_logs_subject" CHECK (num_nonnulls("customer_id", "shipment_party_id") = 1);
--   ALTER TABLE "manifests" DROP CONSTRAINT "manifests_version", DROP COLUMN "cargo_line_count",
--     ADD CONSTRAINT "manifests_version" CHECK ("version" >= 1 AND "passenger_count" >= 1);
--   -- Los pedidos contratados y anulados quedan anulados: borrar sus anulaciones exige desactivar los guardianes.
--   DROP TABLE "cargo_cancellations"; DROP FUNCTION cargo_cancellations_guard();
--   -- cargo_orders_guard() y cargo_order_complete_check(): volver a las de la 20261214010000_fase10_3b_cargo_delivery.
--   -- Permisos: quitarlos de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261215010000_fase10_3c_cargo_cancel_manifest';

ALTER TYPE "manifest_type" ADD VALUE 'CARGO';

-- AlterTable
ALTER TABLE "manifests" ADD COLUMN     "cargo_line_count" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "personal_data_access_logs" ADD COLUMN     "cargo_order_party_id" UUID;

-- CreateTable
CREATE TABLE "cargo_cancellations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "paid_amount" DECIMAL(14,2) NOT NULL,
    "refund_amount" DECIMAL(14,2) NOT NULL,
    "cancelled_by_kind" "membership_change_actor" NOT NULL,
    "cancelled_by_id" UUID NOT NULL,
    "cancelled_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "cargo_cancellations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "cargo_cancellations_tenant_id_id_key" ON "cargo_cancellations"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_cancellations_tenant_id_order_id_key" ON "cargo_cancellations"("tenant_id", "order_id");

-- CreateIndex
CREATE INDEX "personal_data_access_logs_tenant_id_cargo_order_party_id_ac_idx" ON "personal_data_access_logs"("tenant_id", "cargo_order_party_id", "accessed_at");

-- AddForeignKey
ALTER TABLE "personal_data_access_logs" ADD CONSTRAINT "personal_data_access_logs_tenant_id_cargo_order_party_id_fkey" FOREIGN KEY ("tenant_id", "cargo_order_party_id") REFERENCES "cargo_order_parties"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_cancellations" ADD CONSTRAINT "cargo_cancellations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_cancellations" ADD CONSTRAINT "cargo_cancellations_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "cargo_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ============================================================================
-- Reglas de cada fila (el valor nuevo del enum, como texto: no se usa en la transacción que lo agrega)
-- ============================================================================
ALTER TABLE "manifests" DROP CONSTRAINT "manifests_version";
ALTER TABLE "manifests"
  ADD CONSTRAINT "manifests_version" CHECK ("version" >= 1 AND CASE "type"::text
    WHEN 'PASSENGER' THEN "passenger_count" >= 1 AND "cargo_line_count" = 0
    ELSE "passenger_count" = 0 AND "cargo_line_count" BETWEEN 1 AND 5000 END);

ALTER TABLE "personal_data_access_logs" DROP CONSTRAINT "personal_data_access_logs_subject";
ALTER TABLE "personal_data_access_logs"
  ADD CONSTRAINT "personal_data_access_logs_subject"
  CHECK (num_nonnulls("customer_id", "shipment_party_id", "cargo_order_party_id") = 1);

-- Lo que se devuelve, de 0 a lo cobrado; el motivo, como el de las anulaciones del pedido.
ALTER TABLE "cargo_cancellations"
  ADD CONSTRAINT "cargo_cancellations_amounts" CHECK (
    "paid_amount" >= 0 AND "refund_amount" >= 0 AND "refund_amount" <= "paid_amount"
    AND char_length(btrim("reason")) BETWEEN 3 AND 300);

-- ============================================================================
-- Anulación con devolución: solo se agrega; de un pedido contratado, sin nada cargado, y por lo cobrado de verdad
-- ============================================================================
CREATE FUNCTION cargo_cancellations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  paid numeric;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Una anulación de carga no cambia ni se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cargo_orders o WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.order_id
                    AND o.status::text IN ('CONTRACTED', 'SCHEDULED'))
     OR EXISTS (SELECT 1 FROM cargo_assignments a WHERE a.tenant_id = NEW.tenant_id AND a.order_id = NEW.order_id
                   AND a.status IN ('PLANNED', 'CONFIRMED') AND a.loaded_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Se anula con devolución un pedido contratado que aún no se cargó'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_cancellations_before_loading';
  END IF;
  SELECT coalesce(sum(l.line_total), 0) INTO paid FROM sale_lines l
   WHERE l.tenant_id = NEW.tenant_id AND l.cargo_order_id = NEW.order_id AND l.status = 'ACTIVE';
  IF NEW.paid_amount <> paid THEN
    RAISE EXCEPTION 'Lo cobrado de la anulación es lo de la venta del pedido (S/ %)', paid
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_cancellations_paid';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cargo_cancellations_guard BEFORE INSERT OR UPDATE OR DELETE ON "cargo_cancellations"
  FOR EACH ROW EXECUTE FUNCTION cargo_cancellations_guard();

-- ============================================================================
-- El pedido: también CONTRACTED o SCHEDULED → CANCELLED, con su anulación
-- ============================================================================

-- Como en la 10.3b y, además: un pedido contratado sin nada cargado se anula (con su devolución).
CREATE OR REPLACE FUNCTION cargo_orders_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF (to_jsonb(NEW) - 'status' - 'cancelled_at' - 'cancel_reason' - 'cancelled_by_kind' - 'cancelled_by_id' - 'updated_at'
        - 'payment_mode' - 'contracted_at' - 'contracted_by_kind' - 'contracted_by_id')
     <> (to_jsonb(OLD) - 'status' - 'cancelled_at' - 'cancel_reason' - 'cancelled_by_kind' - 'cancelled_by_id' - 'updated_at'
        - 'payment_mode' - 'contracted_at' - 'contracted_by_kind' - 'contracted_by_id')
  THEN
    RAISE EXCEPTION 'De un pedido de carga solo cambian su estado, su contratación y su anulación'
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'CANCELLED' THEN
    RAISE EXCEPTION 'Un pedido de carga anulado no cambia' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.payment_mode, NEW.contracted_at, NEW.contracted_by_kind, NEW.contracted_by_id)
       IS DISTINCT FROM (OLD.payment_mode, OLD.contracted_at, OLD.contracted_by_kind, OLD.contracted_by_id)
     AND NOT (OLD.status = 'APPROVED' AND NEW.status = 'CONTRACTED' AND OLD.contracted_at IS NULL) THEN
    RAISE EXCEPTION 'La contratación de un pedido de carga se registra una vez, al contratarlo'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'REQUESTED' AND NEW.status IN ('QUOTED', 'CANCELLED'))
    OR (OLD.status = 'QUOTED' AND NEW.status IN ('REQUESTED', 'APPROVED', 'CANCELLED'))
    OR (OLD.status = 'APPROVED' AND NEW.status IN ('CONTRACTED', 'CANCELLED'))
    OR (OLD.status IN ('CONTRACTED', 'SCHEDULED', 'LOADED', 'IN_TRANSIT', 'UNLOADED')
        AND NEW.status IN ('CONTRACTED', 'SCHEDULED', 'LOADED', 'IN_TRANSIT', 'UNLOADED'))
    OR (OLD.status IN ('CONTRACTED', 'SCHEDULED') AND NEW.status = 'CANCELLED')
    OR (OLD.status = 'UNLOADED' AND NEW.status = 'DELIVERED')) THEN
    RAISE EXCEPTION 'Un pedido de carga no pasa de % a %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Como en la 10.3b y, además: contratado y anulado si y solo si tiene su anulación, y entonces sin venta activa.
CREATE OR REPLACE FUNCTION cargo_order_complete_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  oid uuid;
  o cargo_orders%ROWTYPE;
  n int;
BEGIN
  IF TG_TABLE_NAME = 'cargo_orders' THEN oid := NEW.id;
  ELSIF TG_TABLE_NAME = 'sale_lines' THEN oid := NEW.cargo_order_id;
  ELSE oid := NEW.order_id;
  END IF;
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
  -- Una enviada, solo y siempre en QUOTED; una aceptada, siempre desde APPROVED y nunca antes.
  IF (o.status = 'QUOTED') <> EXISTS (
       SELECT 1 FROM cargo_quotes q WHERE q.tenant_id = o.tenant_id AND q.order_id = oid AND q.status = 'SENT')
     OR (o.status IN ('APPROVED', 'CONTRACTED', 'SCHEDULED', 'LOADED', 'IN_TRANSIT', 'UNLOADED', 'DELIVERED')
         AND NOT EXISTS (
       SELECT 1 FROM cargo_quotes q WHERE q.tenant_id = o.tenant_id AND q.order_id = oid AND q.status = 'ACCEPTED'))
     OR (o.status IN ('REQUESTED', 'QUOTED') AND EXISTS (
       SELECT 1 FROM cargo_quotes q WHERE q.tenant_id = o.tenant_id AND q.order_id = oid AND q.status = 'ACCEPTED')) THEN
    RAISE EXCEPTION 'El estado del pedido de carga no coincide con sus cotizaciones'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_orders_quotes';
  END IF;
  -- La venta: una línea activa con pago en origen; con pago en destino, ninguna hasta que se cobra y una al entregar;
  -- ninguna sin contratar, y ninguna en un pedido contratado y anulado (10.3c).
  SELECT count(*) INTO n FROM sale_lines l
   WHERE l.tenant_id = o.tenant_id AND l.cargo_order_id = oid AND l.status = 'ACTIVE';
  IF (o.contracted_at IS NULL AND n <> 0)
     OR (o.contracted_at IS NOT NULL AND o.status = 'CANCELLED' AND n <> 0)
     OR (o.contracted_at IS NOT NULL AND o.status <> 'CANCELLED' AND NOT (
           (o.payment_mode = 'ORIGIN' AND n = 1)
        OR (o.payment_mode = 'DESTINATION' AND (n = 1 OR (n = 0 AND o.status <> 'DELIVERED'))))) THEN
    RAISE EXCEPTION 'La venta del pedido de carga no coincide con su contratación'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_orders_sale';
  END IF;
  -- Contratado y anulado si y solo si tiene su anulación con devolución (10.3c).
  IF (o.status = 'CANCELLED' AND o.contracted_at IS NOT NULL) <> EXISTS (
       SELECT 1 FROM cargo_cancellations c WHERE c.tenant_id = o.tenant_id AND c.order_id = oid) THEN
    RAISE EXCEPTION 'Un pedido de carga contratado se anula con su devolución, y solo entonces la tiene'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_orders_cancellation';
  END IF;
  -- Entregado si y solo si tiene su entrega (10.3b).
  IF (o.status = 'DELIVERED') <> EXISTS (
       SELECT 1 FROM cargo_deliveries d WHERE d.tenant_id = o.tenant_id AND d.order_id = oid) THEN
    RAISE EXCEPTION 'Un pedido de carga está entregado cuando tiene su entrega, y solo entonces'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_orders_delivered';
  END IF;
  -- De contratado a descargado, el estado es el de sus renglones (10.2b y 10.3a).
  IF o.status IN ('CONTRACTED', 'SCHEDULED', 'LOADED', 'IN_TRANSIT', 'UNLOADED') THEN
    IF o.status <> cargo_order_progress(o.tenant_id, oid) THEN
      RAISE EXCEPTION 'El estado del pedido de carga (%) no coincide con el de sus renglones (%)',
        o.status, cargo_order_progress(o.tenant_id, oid)
        USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_orders_progress';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cargo_cancellations_order_complete AFTER INSERT ON "cargo_cancellations"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cargo_order_complete_check();

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "cargo_cancellations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cargo_cancellations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cargo_cancellations"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034)
-- ============================================================================
GRANT SELECT, INSERT ON "cargo_cancellations" TO yebo_app;

-- ============================================================================
-- Permisos de la anulación con devolución y del manifiesto (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'cargo.refund', 'CARGO',
   'Anular un pedido de carga contratado antes de cargarlo y decidir cuánto se devuelve', true, now()),
  (gen_random_uuid(), 'cargo.manifest', 'CARGO',
   'Emitir y ver manifiestos de carga y de vehículos (con los documentos completos de remitentes y consignatarios)',
   true, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET
  "permission_codes" = "permission_codes"
    || ARRAY(SELECT c FROM unnest(ARRAY['cargo.refund', 'cargo.manifest']) c WHERE NOT (c = ANY ("permission_codes"))),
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
       WHERE p.code IN ('cargo.refund', 'cargo.manifest')
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
