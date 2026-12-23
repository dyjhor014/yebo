-- Fase 10.2b · Asignación de la carga a un viaje (main-flows F6; capacity-and-inventory, ejemplo G; data-dictionary §10;
-- plan de la Fase 10: F10-Q10 y F10-Q11).
--   cargo_assignments: un renglón de un pedido contratado en un viaje, en el tramo del origen al destino del pedido, en
--     una zona y, si la zona los tiene, en sus espacios (uno por unidad). Guarda la compatibilidad física y lo que ocupa
--     (fit), calculados al asignar: no cambian si después cambia el plano. Ocupa en el motor de inventario con titular
--     CARGO_ASSIGNMENT mientras está PLANNED (espera la aprobación de la zona) o CONFIRMED.
--   La aprobación o el rechazo los da otra persona que quien pidió la asignación (cuatro ojos, F10-Q11), una sola vez.
--     Rechazada o liberada, deja de ocupar. Una sola asignación activa por renglón.
--   cargo_orders: CONTRACTED pasa a SCHEDULED cuando todos sus renglones tienen una asignación activa, y vuelve a
--     CONTRACTED si se libera o se rechaza una.
--   Al cerrar la transacción (comprobación diferida): una asignación activa ocupa exactamente sus espacios y los cupos de
--     su zona en su viaje y su tramo, y una que ya no está activa no ocupa nada; solo los pedidos contratados tienen
--     asignaciones activas; el pedido está programado si y solo si todos sus renglones tienen viaje.
--   Permisos cargo.assign y cargo.assignment.approve (sensible), en la plantilla Administrador.
--
-- Reversión (como yebo_owner; se pierden las asignaciones; antes, desactivar FORCE RLS o ir tenant a tenant):
--   -- Liberar lo que ocupan (resource_allocations y pool_allocations de holder_type CARGO_ASSIGNMENT, ajustando
--   --   trip_pool_segment_usage) y devolver los pedidos SCHEDULED a CONTRACTED (con cargo_orders_guard desactivado).
--   DROP TABLE "cargo_assignments";
--   DROP FUNCTION cargo_assignments_guard(), cargo_assignment_consistency_check();
--   DROP TYPE "cargo_assignment_status";
--   DROP INDEX "cargo_items_tenant_id_order_id_id_key";
--   -- cargo_orders_guard() y cargo_order_complete_check(): volver a las de la 20261211010000_fase10_2a_cargo_contracts.
--   -- Permisos: quitarlos de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261212010000_fase10_2b_cargo_assignments';

-- CreateEnum
CREATE TYPE "cargo_assignment_status" AS ENUM ('PLANNED', 'CONFIRMED', 'REJECTED', 'RELEASED');

-- CreateTable
CREATE TABLE "cargo_assignments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "from_seq" SMALLINT NOT NULL,
    "to_seq" SMALLINT NOT NULL,
    "zone_code" TEXT NOT NULL,
    "slot_codes" TEXT[],
    "status" "cargo_assignment_status" NOT NULL,
    "needs_approval" BOOLEAN NOT NULL,
    "fit" JSONB NOT NULL,
    "created_by_kind" "membership_change_actor" NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decided_at" TIMESTAMPTZ(6),
    "decided_by_kind" "membership_change_actor",
    "decided_by_id" UUID,
    "decision_reason" TEXT,
    "released_at" TIMESTAMPTZ(6),
    "released_by_kind" "membership_change_actor",
    "released_by_id" UUID,
    "release_reason" TEXT,

    CONSTRAINT "cargo_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cargo_assignments_tenant_id_order_id_idx" ON "cargo_assignments"("tenant_id", "order_id");

-- CreateIndex
CREATE INDEX "cargo_assignments_tenant_id_order_id_item_id_idx" ON "cargo_assignments"("tenant_id", "order_id", "item_id");

-- CreateIndex
CREATE INDEX "cargo_assignments_tenant_id_trip_id_from_seq_idx" ON "cargo_assignments"("tenant_id", "trip_id", "from_seq");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_assignments_tenant_id_id_key" ON "cargo_assignments"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_items_tenant_id_order_id_id_key" ON "cargo_items"("tenant_id", "order_id", "id");

-- AddForeignKey
ALTER TABLE "cargo_assignments" ADD CONSTRAINT "cargo_assignments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_assignments" ADD CONSTRAINT "cargo_assignments_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "cargo_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_assignments" ADD CONSTRAINT "cargo_assignments_tenant_id_order_id_item_id_fkey" FOREIGN KEY ("tenant_id", "order_id", "item_id") REFERENCES "cargo_items"("tenant_id", "order_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_assignments" ADD CONSTRAINT "cargo_assignments_tenant_id_trip_id_fkey" FOREIGN KEY ("tenant_id", "trip_id") REFERENCES "trips"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ============================================================================
-- Reglas de cada fila
-- ============================================================================

-- Tramo hacia adelante; espacios sin nulos; la decisión va entera, solo si la zona exige aprobación, y la toma otra
-- persona que quien pidió la asignación; el motivo, solo al rechazar; la liberación va entera y solo en RELEASED.
ALTER TABLE "cargo_assignments"
  ADD CONSTRAINT "cargo_assignments_state" CHECK (
    "from_seq" >= 0 AND "from_seq" < "to_seq"
    AND "slot_codes" IS NOT NULL AND array_position("slot_codes", NULL) IS NULL AND cardinality("slot_codes") <= 50
    AND length("zone_code") BETWEEN 1 AND 12
    AND num_nonnulls("decided_at", "decided_by_kind", "decided_by_id") IN (0, 3)
    AND num_nonnulls("released_at", "released_by_kind", "released_by_id", "release_reason") IN (0, 4)
    AND ("status" = 'RELEASED') = ("released_at" IS NOT NULL)
    AND ("decided_at" IS NULL OR "needs_approval")
    AND ("status" <> 'PLANNED' OR ("needs_approval" AND "decided_at" IS NULL))
    AND ("status" <> 'CONFIRMED' OR "needs_approval" = ("decided_at" IS NOT NULL))
    AND ("status" <> 'REJECTED' OR "decided_at" IS NOT NULL)
    AND ("decision_reason" IS NOT NULL) = ("status" = 'REJECTED')
    AND ("decision_reason" IS NULL OR length(trim("decision_reason")) BETWEEN 3 AND 300)
    AND ("release_reason" IS NULL OR length(trim("release_reason")) BETWEEN 3 AND 300)
    AND NOT ("decided_by_kind" = "created_by_kind" AND "decided_by_id" = "created_by_id"));

-- Una sola asignación activa por renglón.
CREATE UNIQUE INDEX "cargo_assignments_one_active" ON "cargo_assignments"("tenant_id", "item_id")
  WHERE "status" IN ('PLANNED', 'CONFIRMED');

-- Nace planificada si la zona exige aprobación y confirmada si no. Solo cambian su estado, su decisión (una vez, al
-- aprobarla o rechazarla) y su liberación (una vez). Los estados de la carga y la descarga llegarán con la 10.3. No se
-- borra.
CREATE FUNCTION cargo_assignments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una asignación de carga no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('PLANNED', 'CONFIRMED') OR (NEW.status = 'PLANNED') <> NEW.needs_approval THEN
      RAISE EXCEPTION 'Una asignación de carga nace planificada si exige aprobación, y confirmada si no'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'decided_at' - 'decided_by_kind' - 'decided_by_id' - 'decision_reason'
        - 'released_at' - 'released_by_kind' - 'released_by_id' - 'release_reason')
     <> (to_jsonb(OLD) - 'status' - 'decided_at' - 'decided_by_kind' - 'decided_by_id' - 'decision_reason'
        - 'released_at' - 'released_by_kind' - 'released_by_id' - 'release_reason') THEN
    RAISE EXCEPTION 'De una asignación de carga solo cambian su estado, su decisión y su liberación'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.decided_at, NEW.decided_by_kind, NEW.decided_by_id, NEW.decision_reason)
       IS DISTINCT FROM (OLD.decided_at, OLD.decided_by_kind, OLD.decided_by_id, OLD.decision_reason)
     AND NOT (OLD.status = 'PLANNED' AND NEW.status IN ('CONFIRMED', 'REJECTED')) THEN
    RAISE EXCEPTION 'La decisión de una asignación de carga se registra una vez, al aprobarla o rechazarla'
      USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.released_at, NEW.released_by_kind, NEW.released_by_id, NEW.release_reason)
       IS DISTINCT FROM (OLD.released_at, OLD.released_by_kind, OLD.released_by_id, OLD.release_reason)
     AND NOT (OLD.status IN ('PLANNED', 'CONFIRMED') AND NEW.status = 'RELEASED') THEN
    RAISE EXCEPTION 'La liberación de una asignación de carga se registra una vez, al liberarla'
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'PLANNED' AND NEW.status IN ('CONFIRMED', 'REJECTED', 'RELEASED'))
    OR (OLD.status = 'CONFIRMED' AND NEW.status = 'RELEASED')) THEN
    RAISE EXCEPTION 'Una asignación de carga no pasa de % a %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cargo_assignments_guard BEFORE INSERT OR UPDATE OR DELETE ON "cargo_assignments"
  FOR EACH ROW EXECUTE FUNCTION cargo_assignments_guard();

-- Como en la 10.2a y, además: CONTRACTED pasa a SCHEDULED (todos los renglones con viaje) y SCHEDULED vuelve a
-- CONTRACTED (se libera o se rechaza una asignación). Los estados de la 10.3 llegarán con su migración. No se borra.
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
    OR (OLD.status = 'CONTRACTED' AND NEW.status = 'SCHEDULED')
    OR (OLD.status = 'SCHEDULED' AND NEW.status = 'CONTRACTED')) THEN
    RAISE EXCEPTION 'Un pedido de carga no pasa de % a %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Como en la 10.2a y, además: un pedido contratado está programado (SCHEDULED) si y solo si todos sus renglones tienen
-- una asignación activa. También se comprueba cuando se inserta o cambia una asignación.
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
  -- La venta: una línea activa con pago en origen; ninguna con pago en destino (hasta la 10.3) ni sin contratar.
  SELECT count(*) INTO n FROM sale_lines l
   WHERE l.tenant_id = o.tenant_id AND l.cargo_order_id = oid AND l.status = 'ACTIVE';
  IF (o.contracted_at IS NULL AND n <> 0)
     OR (o.contracted_at IS NOT NULL AND o.status <> 'CANCELLED'
         AND n <> CASE WHEN o.payment_mode = 'ORIGIN' THEN 1 ELSE 0 END) THEN
    RAISE EXCEPTION 'La venta del pedido de carga no coincide con su contratación'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_orders_sale';
  END IF;
  -- Programado: todos sus renglones con una asignación activa, y solo entonces (10.2b).
  IF o.status IN ('CONTRACTED', 'SCHEDULED') THEN
    SELECT count(*) INTO n FROM cargo_items i
     WHERE i.tenant_id = o.tenant_id AND i.order_id = oid AND NOT EXISTS (
       SELECT 1 FROM cargo_assignments a
        WHERE a.tenant_id = i.tenant_id AND a.item_id = i.id AND a.status IN ('PLANNED', 'CONFIRMED'));
    IF (o.status = 'SCHEDULED') <> (n = 0) THEN
      RAISE EXCEPTION 'Un pedido de carga está programado cuando todos sus renglones tienen viaje, y solo entonces'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_orders_scheduled';
    END IF;
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER cargo_assignments_order_complete AFTER INSERT OR UPDATE ON "cargo_assignments"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cargo_order_complete_check();

-- Al cerrar: una asignación activa es de un pedido contratado y ocupa exactamente sus espacios (uno por unidad del
-- renglón, o ninguno si la zona no los tiene) y cupos de su zona, en su viaje y su tramo; una que ya no está activa no
-- ocupa nada.
CREATE FUNCTION cargo_assignment_consistency_check() RETURNS trigger LANGUAGE plpgsql AS $$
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
    IF ostatus NOT IN ('CONTRACTED', 'SCHEDULED') THEN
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
CREATE CONSTRAINT TRIGGER cargo_assignments_consistent AFTER INSERT OR UPDATE ON "cargo_assignments"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cargo_assignment_consistency_check();

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "cargo_assignments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cargo_assignments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cargo_assignments"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034)
-- ============================================================================
GRANT SELECT, INSERT ON "cargo_assignments" TO yebo_app;
GRANT UPDATE ("status", "decided_at", "decided_by_kind", "decided_by_id", "decision_reason", "released_at",
              "released_by_kind", "released_by_id", "release_reason") ON "cargo_assignments" TO yebo_app;

-- ============================================================================
-- Permisos de la asignación (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'cargo.assign', 'CARGO',
   'Asignar la carga y los vehículos contratados a un viaje y liberar esas asignaciones', false, now()),
  (gen_random_uuid(), 'cargo.assignment.approve', 'CARGO',
   'Aprobar o rechazar las asignaciones de carga que pidió otra persona en zonas con aprobación manual', true, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET
  "permission_codes" = "permission_codes"
    || ARRAY(SELECT c FROM unnest(ARRAY['cargo.assign', 'cargo.assignment.approve']) c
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
       WHERE p.code IN ('cargo.assign', 'cargo.assignment.approve')
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
