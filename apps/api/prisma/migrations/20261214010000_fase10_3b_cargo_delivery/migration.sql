-- Fase 10.3b · Entrega de la carga (main-flows F6; data-dictionary §10; plan de la Fase 10: F10-Q7, F10-Q9, F10-Q13 y
-- F10-Q15).
--   cargo_pickup_authorizations: a quién más deja recoger el remitente (como F9-Q11). Se revoca, no se borra.
--   cargo_deliveries: una por pedido, solo de un pedido descargado y en su sucursal de destino, al consignatario (su
--     documento coincide con el registrado: índice ciego) o a alguien autorizado y vigente; con pago en destino, ya
--     cobrado. Solo se agrega. El pedido pasa de UNLOADED a DELIVERED; entregado si y solo si tiene su entrega.
--   cargo_evidence: fotos privadas del estado de un renglón al cargarlo (de su asignación) o de la entrega. Solo se
--     agregan. file_assets gana el tipo CARGO_EVIDENCE (JPEG privado de hasta 5 MB).
--   sale_lines: con pago en destino, la línea del pedido se registra al cobrar, antes de entregar.
--   tenant_settings.cargo_vehicle_photos_on_load: un vehículo se carga después de tomarle las 4 fotos (lo exige el
--     servicio).
--   Permiso cargo.deliver, en la plantilla Administrador.
--
-- Reversión (como yebo_owner; se pierden las entregas, las autorizaciones y la evidencia de la carga; antes, desactivar
-- FORCE RLS o ir tenant a tenant):
--   -- Devolver a UNLOADED los pedidos DELIVERED (con cargo_orders_guard desactivado) y anular las líneas de venta
--   --   cobradas en destino de los que no se entregaron, si se quiere volver a la regla de la 10.2a.
--   DROP TABLE "cargo_evidence"; DROP TABLE "cargo_deliveries"; DROP TABLE "cargo_pickup_authorizations";
--   DROP FUNCTION cargo_deliveries_guard(), cargo_pickup_authorizations_guard(), cargo_evidence_guard();
--   DELETE FROM "file_assets" WHERE "kind" = 'CARGO_EVIDENCE';  -- y sus objetos en el almacenamiento
--   -- file_assets_kind_rules: volver a la de la 20261205010000_fase9_4b_exceptions (el valor del enum queda).
--   ALTER TABLE "tenant_settings" DROP COLUMN "cargo_vehicle_photos_on_load";
--   -- cargo_orders_guard(), cargo_order_complete_check() y cargo_assignment_consistency_check(): volver a las de la
--   --   20261213010000_fase10_3a_cargo_loading; sale_lines_insert_guard(), a la de la 20261211010000_fase10_2a.
--   -- Permiso: quitarlo de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261214010000_fase10_3b_cargo_delivery';

ALTER TYPE "file_asset_kind" ADD VALUE 'CARGO_EVIDENCE';

-- AlterTable
ALTER TABLE "tenant_settings" ADD COLUMN     "cargo_vehicle_photos_on_load" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "cargo_pickup_authorizations" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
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

    CONSTRAINT "cargo_pickup_authorizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cargo_deliveries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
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

    CONSTRAINT "cargo_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cargo_evidence" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "assignment_id" UUID,
    "delivery_id" UUID,
    "file_asset_id" UUID NOT NULL,
    "created_by_kind" "membership_change_actor" NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "cargo_evidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cargo_pickup_authorizations_tenant_id_order_id_idx" ON "cargo_pickup_authorizations"("tenant_id", "order_id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_pickup_authorizations_tenant_id_id_key" ON "cargo_pickup_authorizations"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "cargo_deliveries_tenant_id_pickup_authorization_id_idx" ON "cargo_deliveries"("tenant_id", "pickup_authorization_id");

-- CreateIndex
CREATE INDEX "cargo_deliveries_tenant_id_branch_id_idx" ON "cargo_deliveries"("tenant_id", "branch_id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_deliveries_tenant_id_id_key" ON "cargo_deliveries"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_deliveries_tenant_id_order_id_key" ON "cargo_deliveries"("tenant_id", "order_id");

-- CreateIndex
CREATE INDEX "cargo_evidence_tenant_id_order_id_idx" ON "cargo_evidence"("tenant_id", "order_id");

-- CreateIndex
CREATE INDEX "cargo_evidence_tenant_id_assignment_id_idx" ON "cargo_evidence"("tenant_id", "assignment_id");

-- CreateIndex
CREATE INDEX "cargo_evidence_tenant_id_delivery_id_idx" ON "cargo_evidence"("tenant_id", "delivery_id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_evidence_tenant_id_id_key" ON "cargo_evidence"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_evidence_tenant_id_file_asset_id_key" ON "cargo_evidence"("tenant_id", "file_asset_id");

-- AddForeignKey
ALTER TABLE "cargo_pickup_authorizations" ADD CONSTRAINT "cargo_pickup_authorizations_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_pickup_authorizations" ADD CONSTRAINT "cargo_pickup_authorizations_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "cargo_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_deliveries" ADD CONSTRAINT "cargo_deliveries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_deliveries" ADD CONSTRAINT "cargo_deliveries_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "cargo_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_deliveries" ADD CONSTRAINT "cargo_deliveries_tenant_id_pickup_authorization_id_fkey" FOREIGN KEY ("tenant_id", "pickup_authorization_id") REFERENCES "cargo_pickup_authorizations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_deliveries" ADD CONSTRAINT "cargo_deliveries_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_evidence" ADD CONSTRAINT "cargo_evidence_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_evidence" ADD CONSTRAINT "cargo_evidence_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "cargo_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_evidence" ADD CONSTRAINT "cargo_evidence_tenant_id_assignment_id_fkey" FOREIGN KEY ("tenant_id", "assignment_id") REFERENCES "cargo_assignments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_evidence" ADD CONSTRAINT "cargo_evidence_tenant_id_delivery_id_fkey" FOREIGN KEY ("tenant_id", "delivery_id") REFERENCES "cargo_deliveries"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_evidence" ADD CONSTRAINT "cargo_evidence_tenant_id_file_asset_id_fkey" FOREIGN KEY ("tenant_id", "file_asset_id") REFERENCES "file_assets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ============================================================================
-- Reglas de cada fila (el valor nuevo del enum, como texto: no se usa en la transacción que lo agrega)
-- ============================================================================
ALTER TABLE "file_assets" DROP CONSTRAINT "file_assets_kind_rules";
ALTER TABLE "file_assets"
  ADD CONSTRAINT "file_assets_kind_rules" CHECK (CASE "kind"::text
    WHEN 'VEHICLE_DOCUMENT' THEN "visibility" = 'PRIVATE' AND "mime" IN ('application/pdf', 'image/jpeg', 'image/png')
    WHEN 'INSPECTION_EVIDENCE' THEN "visibility" = 'PRIVATE' AND "mime" = 'image/jpeg' AND "size_bytes" <= 5242880
    WHEN 'SHIPMENT_EVIDENCE' THEN "visibility" = 'PRIVATE' AND "mime" = 'image/jpeg' AND "size_bytes" <= 5242880
    WHEN 'CARGO_EVIDENCE' THEN "visibility" = 'PRIVATE' AND "mime" = 'image/jpeg' AND "size_bytes" <= 5242880
    ELSE "visibility" = 'PUBLIC' AND "mime" <> 'application/pdf' AND "size_bytes" <= 5242880 END);

-- Recoge una persona (nunca con RUC): el consignatario o alguien autorizado; las notas, cortas.
ALTER TABLE "cargo_deliveries"
  ADD CONSTRAINT "cargo_deliveries_state" CHECK (
    "relationship"::text IN ('RECIPIENT', 'AUTHORIZED')
    AND ("relationship"::text = 'AUTHORIZED') = ("pickup_authorization_id" IS NOT NULL)
    AND "doc_type"::text <> 'RUC'
    AND ("notes" IS NULL OR length(trim("notes")) BETWEEN 3 AND 500));

ALTER TABLE "cargo_pickup_authorizations"
  ADD CONSTRAINT "cargo_pickup_authorizations_state" CHECK (
    "doc_type"::text <> 'RUC'
    AND num_nonnulls("revoked_at", "revoked_by_kind", "revoked_by_id") IN (0, 3));

ALTER TABLE "cargo_evidence"
  ADD CONSTRAINT "cargo_evidence_target" CHECK (num_nonnulls("assignment_id", "delivery_id") = 1);

-- ============================================================================
-- Autorizaciones de recojo: se agregan mientras el pedido no está entregado ni anulado; solo se revocan, una vez
-- ============================================================================
CREATE FUNCTION cargo_pickup_authorizations_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una autorización de recojo no se borra: se revoca' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.revoked_at IS NOT NULL OR NOT EXISTS (
         SELECT 1 FROM cargo_orders o WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.order_id
            AND o.status::text NOT IN ('DELIVERED', 'CANCELLED')) THEN
      RAISE EXCEPTION 'Se autoriza a recoger un pedido que aún no se entregó ni se anuló'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'revoked_at' - 'revoked_by_kind' - 'revoked_by_id')
     <> (to_jsonb(OLD) - 'revoked_at' - 'revoked_by_kind' - 'revoked_by_id') OR OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Una autorización de recojo solo se revoca, una vez' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cargo_pickup_authorizations_guard BEFORE INSERT OR UPDATE OR DELETE ON "cargo_pickup_authorizations"
  FOR EACH ROW EXECUTE FUNCTION cargo_pickup_authorizations_guard();

-- ============================================================================
-- Entrega: solo se agrega; de un pedido descargado, en su destino, a quien corresponde y ya pagado
-- ============================================================================
CREATE FUNCTION cargo_deliveries_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o cargo_orders%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Una entrega de carga no cambia ni se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO o FROM cargo_orders WHERE tenant_id = NEW.tenant_id AND id = NEW.order_id FOR UPDATE;
  IF o.status::text <> 'UNLOADED' OR NEW.branch_id <> o.destination_branch_id THEN
    RAISE EXCEPTION 'Se entrega un pedido descargado, en su sucursal de destino' USING ERRCODE = 'check_violation';
  END IF;
  IF o.payment_mode::text = 'DESTINATION' AND NOT EXISTS (
       SELECT 1 FROM sale_lines l WHERE l.tenant_id = o.tenant_id AND l.cargo_order_id = o.id AND l.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'Con pago en destino, se cobra antes de entregar' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.relationship::text = 'RECIPIENT' AND NOT EXISTS (
       SELECT 1 FROM cargo_order_parties p
        WHERE p.tenant_id = NEW.tenant_id AND p.order_id = NEW.order_id AND p.role::text = 'RECIPIENT'
          AND p.doc_type = NEW.doc_type AND p.doc_number_bidx = NEW.doc_number_bidx) THEN
    RAISE EXCEPTION 'El documento de quien recoge no es el del consignatario' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.relationship::text = 'AUTHORIZED' AND NOT EXISTS (
       SELECT 1 FROM cargo_pickup_authorizations z
        WHERE z.tenant_id = NEW.tenant_id AND z.id = NEW.pickup_authorization_id AND z.order_id = NEW.order_id
          AND z.revoked_at IS NULL AND z.doc_type = NEW.doc_type AND z.doc_number_bidx = NEW.doc_number_bidx) THEN
    RAISE EXCEPTION 'Quien recoge no está autorizado por el remitente' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cargo_deliveries_guard BEFORE INSERT OR UPDATE OR DELETE ON "cargo_deliveries"
  FOR EACH ROW EXECUTE FUNCTION cargo_deliveries_guard();

-- ============================================================================
-- Evidencia: solo se agrega; de su pedido, y su archivo es una foto de evidencia de la carga
-- ============================================================================
CREATE FUNCTION cargo_evidence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'La evidencia de la carga no cambia ni se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM file_assets f WHERE f.tenant_id = NEW.tenant_id AND f.id = NEW.file_asset_id
                    AND f.kind::text = 'CARGO_EVIDENCE' AND f.status = 'READY')
     OR NOT EXISTS (
       SELECT 1 FROM cargo_assignments a WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.assignment_id
          AND a.order_id = NEW.order_id
       UNION ALL
       SELECT 1 FROM cargo_deliveries d WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.delivery_id
          AND d.order_id = NEW.order_id) THEN
    RAISE EXCEPTION 'La evidencia es de su pedido y es una foto de la carga'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_evidence_of_order';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cargo_evidence_guard BEFORE INSERT OR UPDATE OR DELETE ON "cargo_evidence"
  FOR EACH ROW EXECUTE FUNCTION cargo_evidence_guard();

-- ============================================================================
-- El pedido: UNLOADED → DELIVERED; entregado si y solo si tiene su entrega; el cobro en destino
-- ============================================================================

-- Como en la 10.3a y, además: un pedido descargado pasa a entregado (DELIVERED, que ya no cambia).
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
    OR (OLD.status = 'UNLOADED' AND NEW.status = 'DELIVERED')) THEN
    RAISE EXCEPTION 'Un pedido de carga no pasa de % a %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Como en la 10.3a y, además: el cobro en destino (una línea antes de entregar) y entregado si y solo si tiene entrega.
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
  -- ninguna sin contratar.
  SELECT count(*) INTO n FROM sale_lines l
   WHERE l.tenant_id = o.tenant_id AND l.cargo_order_id = oid AND l.status = 'ACTIVE';
  IF (o.contracted_at IS NULL AND n <> 0)
     OR (o.contracted_at IS NOT NULL AND o.status <> 'CANCELLED' AND NOT (
           (o.payment_mode = 'ORIGIN' AND n = 1)
        OR (o.payment_mode = 'DESTINATION' AND (n = 1 OR (n = 0 AND o.status <> 'DELIVERED'))))) THEN
    RAISE EXCEPTION 'La venta del pedido de carga no coincide con su contratación'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_orders_sale';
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
CREATE CONSTRAINT TRIGGER cargo_deliveries_order_complete AFTER INSERT ON "cargo_deliveries"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cargo_order_complete_check();

-- Como en la 10.3a: también los pedidos entregados conservan sus asignaciones.
CREATE OR REPLACE FUNCTION cargo_assignment_consistency_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a cargo_assignments%ROWTYPE;
  qty int; res_all int; res_ok int; pool_all int; pool_ok int; ostatus text;
BEGIN
  SELECT * INTO a FROM cargo_assignments WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
  SELECT i.quantity INTO qty FROM cargo_items i WHERE i.tenant_id = a.tenant_id AND i.id = a.item_id;
  SELECT o.status::text INTO ostatus FROM cargo_orders o WHERE o.tenant_id = a.tenant_id AND o.id = a.order_id;
  SELECT count(*),
         count(*) FILTER (WHERE r.trip_id = a.trip_id AND r.stop_range = int4range(a.from_seq, a.to_seq)
                            AND t.zone_code = a.zone_code AND t.code = ANY (a.slot_codes))
    INTO res_all, res_ok
    FROM resource_allocations r JOIN trip_resources t ON t.tenant_id = r.tenant_id AND t.id = r.trip_resource_id
   WHERE r.tenant_id = a.tenant_id AND r.holder_type = 'CARGO_ASSIGNMENT' AND r.holder_id = a.id
     AND r.status <> 'RELEASED';
  SELECT count(*),
         count(*) FILTER (WHERE c.trip_id = a.trip_id AND p.stop_range = int4range(a.from_seq, a.to_seq)
                            AND c.scope = 'ZONE' AND c.zone_code = a.zone_code)
    INTO pool_all, pool_ok
    FROM pool_allocations p JOIN trip_capacity_pools c ON c.tenant_id = p.tenant_id AND c.id = p.pool_id
   WHERE p.tenant_id = a.tenant_id AND p.holder_type = 'CARGO_ASSIGNMENT' AND p.holder_id = a.id
     AND p.status <> 'RELEASED';
  IF a.status IN ('PLANNED', 'CONFIRMED') THEN
    IF ostatus NOT IN ('CONTRACTED', 'SCHEDULED', 'LOADED', 'IN_TRANSIT', 'UNLOADED', 'DELIVERED') THEN
      RAISE EXCEPTION 'Solo un pedido de carga contratado tiene asignaciones activas'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_assignments_contracted';
    END IF;
    IF res_all <> res_ok OR res_ok <> cardinality(a.slot_codes) OR cardinality(a.slot_codes) NOT IN (0, qty)
       OR pool_all <> pool_ok OR res_ok + pool_ok = 0 THEN
      RAISE EXCEPTION 'Una asignación de carga activa ocupa sus espacios y los cupos de su zona en su tramo'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_assignments_hold';
    END IF;
  ELSIF res_all + pool_all > 0 THEN
    RAISE EXCEPTION 'Una asignación de carga rechazada o liberada no ocupa nada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_assignments_hold';
  END IF;
  RETURN NULL;
END $$;

-- Como en la 10.2a y, además: con pago en destino, la línea se registra al cobrar, antes de entregar.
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
  IF NEW.cargo_order_id IS NOT NULL AND (NEW.discount <> 0 OR NEW.quantity <> 1 OR NOT EXISTS (
       SELECT 1 FROM cargo_orders o
         JOIN cargo_quotes q ON q.tenant_id = o.tenant_id AND q.order_id = o.id AND q.status = 'ACCEPTED'
        WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.cargo_order_id AND q.total = NEW.line_total
          AND ((o.payment_mode = 'ORIGIN' AND o.status = 'CONTRACTED')
            OR (o.payment_mode = 'DESTINATION'
                AND o.status IN ('CONTRACTED', 'SCHEDULED', 'LOADED', 'IN_TRANSIT', 'UNLOADED'))))) THEN
    RAISE EXCEPTION 'La línea de una carga es por el total aceptado: con pago en origen, al contratar; en destino, antes de entregar'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_lines_cargo_total';
  END IF;
  RETURN NEW;
END $$;

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "cargo_pickup_authorizations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cargo_pickup_authorizations" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cargo_pickup_authorizations"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "cargo_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cargo_deliveries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cargo_deliveries"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "cargo_evidence" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cargo_evidence" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cargo_evidence"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034)
-- ============================================================================
GRANT SELECT, INSERT ON "cargo_pickup_authorizations" TO yebo_app;
GRANT UPDATE ("revoked_at", "revoked_by_kind", "revoked_by_id") ON "cargo_pickup_authorizations" TO yebo_app;
GRANT SELECT, INSERT ON "cargo_deliveries" TO yebo_app;
GRANT SELECT, INSERT ON "cargo_evidence" TO yebo_app;
GRANT UPDATE ("cargo_vehicle_photos_on_load") ON "tenant_settings" TO yebo_app;

-- ============================================================================
-- Permiso de la entrega (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'cargo.deliver', 'CARGO',
   'Entregar la carga y los vehículos, cobrar el pago en destino, anotar a quién autoriza el remitente y tomar las fotos',
   false, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET
  "permission_codes" = "permission_codes"
    || ARRAY(SELECT c FROM unnest(ARRAY['cargo.deliver']) c WHERE NOT (c = ANY ("permission_codes"))),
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
       WHERE p.code IN ('cargo.deliver')
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
