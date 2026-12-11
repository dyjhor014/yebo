-- Fase 10.2a · Contratación de la carga (main-flows F6; data-dictionary §7 y §10; plan de la Fase 10: F10-Q7).
--   cargo_orders: la contratación, una sola vez, al pasar de APPROVED a CONTRACTED: el modo de pago (en origen o, si la
--     empresa lo permite, en destino), quién y cuándo.
--   sale_lines: concepto CARGO_FREIGHT con su pedido (cargo_order_id), por el total de la cotización aceptada, sin
--     descuento, solo de un pedido contratado con pago en origen; una sola línea activa por pedido.
--   Al cerrar la transacción (comprobación diferida, también al insertar o anular la línea): todo pedido contratado tiene
--     su cotización aceptada; con pago en origen, exactamente una línea activa; con pago en destino, ninguna todavía
--     (se cobra al entregar, en la 10.3); un pedido sin contratar no tiene venta.
--   tenant_settings: la empresa permite contratar la carga con el pago en destino (apagado por defecto, como F9-Q4).
--   Permiso cargo.contract (plantilla Administrador).
--
-- Reversión (como yebo_owner; se pierden las contrataciones; antes, desactivar FORCE RLS o ir tenant a tenant):
--   -- Borrar las líneas CARGO_FREIGHT con sus ventas, pagos y aplicaciones (con sus triggers desactivados) y devolver
--   --   los pedidos CONTRACTED a APPROVED (con cargo_orders_guard desactivado).
--   DROP TRIGGER sale_lines_cargo_complete ON "sale_lines";
--   DROP INDEX "sale_lines_one_active_per_cargo_order";
--   ALTER TABLE "sale_lines" DROP CONSTRAINT "sale_lines_origin", DROP COLUMN "cargo_order_id";
--   ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_origin" CHECK (
--     num_nonnulls("booking_item_id", "shipment_id") = 1 AND ("concept" = 'PASSENGER_FARE') = ("booking_item_id" IS NOT NULL));
--   -- sale_lines_guard() y sale_lines_insert_guard(): volver a las de la 20261202010000_fase9_2_shipments.
--   -- cargo_orders_guard() y cargo_order_complete_check(): volver a las de la 20261209010000_fase10_1_cargo_quotes.
--   ALTER TABLE "cargo_orders" DROP CONSTRAINT "cargo_orders_contract", DROP COLUMN "payment_mode",
--     DROP COLUMN "contracted_at", DROP COLUMN "contracted_by_kind", DROP COLUMN "contracted_by_id";
--   ALTER TABLE "tenant_settings" DROP COLUMN "cargo_allow_pay_at_destination";
--   -- CARGO_FREIGHT queda en el enum (PostgreSQL no lo quita); sin uso, no estorba.
--   -- Permiso: quitarlo de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261211010000_fase10_2a_cargo_contracts';

-- AlterEnum (el valor nuevo no se usa en esta misma transacción fuera de funciones: se compara como texto)
ALTER TYPE "sale_line_concept" ADD VALUE 'CARGO_FREIGHT';

-- AlterTable
ALTER TABLE "cargo_orders" ADD COLUMN     "contracted_at" TIMESTAMPTZ(6),
ADD COLUMN     "contracted_by_id" UUID,
ADD COLUMN     "contracted_by_kind" "membership_change_actor",
ADD COLUMN     "payment_mode" "shipment_payment_mode";

-- AlterTable
ALTER TABLE "sale_lines" ADD COLUMN     "cargo_order_id" UUID;

-- AlterTable
ALTER TABLE "tenant_settings" ADD COLUMN     "cargo_allow_pay_at_destination" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX "sale_lines_tenant_id_cargo_order_id_idx" ON "sale_lines"("tenant_id", "cargo_order_id");

-- AddForeignKey
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_tenant_id_cargo_order_id_fkey" FOREIGN KEY ("tenant_id", "cargo_order_id") REFERENCES "cargo_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ============================================================================
-- Reglas de cada fila
-- ============================================================================

-- La contratación va entera o no va; existe desde CONTRACTED (y en los estados siguientes) y nunca antes.
ALTER TABLE "cargo_orders"
  ADD CONSTRAINT "cargo_orders_contract" CHECK (
    num_nonnulls("payment_mode", "contracted_at", "contracted_by_kind", "contracted_by_id") IN (0, 4)
    AND NOT ("status" IN ('REQUESTED', 'QUOTED', 'APPROVED') AND "contracted_at" IS NOT NULL)
    AND NOT ("status" IN ('CONTRACTED', 'SCHEDULED', 'LOADED', 'IN_TRANSIT', 'UNLOADED', 'DELIVERED')
             AND "contracted_at" IS NULL));

-- Un solo origen por línea: el pasajero de una reserva, un envío o un pedido de carga (el concepto dice cuál).
ALTER TABLE "sale_lines" DROP CONSTRAINT "sale_lines_origin";
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_origin" CHECK (
  num_nonnulls("booking_item_id", "shipment_id", "cargo_order_id") = 1
  AND ("concept" = 'PASSENGER_FARE') = ("booking_item_id" IS NOT NULL)
  AND ("concept"::text = 'CARGO_FREIGHT') = ("cargo_order_id" IS NOT NULL));
CREATE UNIQUE INDEX "sale_lines_one_active_per_cargo_order" ON "sale_lines"("tenant_id", "cargo_order_id")
  WHERE "status" = 'ACTIVE' AND "cargo_order_id" IS NOT NULL;

-- Línea: como en la 9.2; su pedido de carga tampoco cambia.
CREATE OR REPLACE FUNCTION sale_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una línea de venta no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.sale_id, NEW.concept, NEW.description, NEW.quantity, NEW.unit_price, NEW.discount,
      NEW.discount_reason, NEW.line_total, NEW.booking_item_id, NEW.created_at, NEW.replaces_line_id, NEW.shipment_id,
      NEW.cargo_order_id)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.sale_id, OLD.concept, OLD.description, OLD.quantity, OLD.unit_price, OLD.discount,
      OLD.discount_reason, OLD.line_total, OLD.booking_item_id, OLD.created_at, OLD.replaces_line_id, OLD.shipment_id,
      OLD.cargo_order_id)
     OR (NEW.status <> OLD.status AND NOT (OLD.status = 'ACTIVE' AND NEW.status = 'CANCELLED')) THEN
    RAISE EXCEPTION 'Una línea de venta solo se anula' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Como en la 9.2 y, además, la línea de un pedido de carga es por el total de su cotización aceptada, sin descuento,
-- de un pedido ya contratado con pago en origen (el pedido pasa a CONTRACTED antes de registrar su venta).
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
        WHERE o.tenant_id = NEW.tenant_id AND o.id = NEW.cargo_order_id AND o.status = 'CONTRACTED'
          AND o.payment_mode = 'ORIGIN' AND q.total = NEW.line_total)) THEN
    RAISE EXCEPTION 'La línea de una carga es por el total aceptado de un pedido contratado con pago en origen'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'sale_lines_cargo_total';
  END IF;
  RETURN NEW;
END $$;

-- Como en la 10.1 y, además: APPROVED pasa a CONTRACTED, y la contratación se escribe una sola vez, en ese paso. Los
-- estados de la 10.2b y la 10.3 llegarán con sus migraciones. No se borra.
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
    OR (OLD.status = 'APPROVED' AND NEW.status IN ('CONTRACTED', 'CANCELLED'))) THEN
    RAISE EXCEPTION 'Un pedido de carga no pasa de % a %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Como en la 10.1 y, además: todo pedido contratado tiene su cotización aceptada; con pago en origen, exactamente una
-- línea de venta activa; con pago en destino, ninguna todavía (se cobra al entregar, 10.3); sin contratar, ninguna.
-- También se comprueba cuando se inserta o se anula la línea de venta de un pedido.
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
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER sale_lines_cargo_complete AFTER INSERT OR UPDATE ON "sale_lines"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.cargo_order_id IS NOT NULL)
  EXECUTE FUNCTION cargo_order_complete_check();

-- ============================================================================
-- Privilegios (ADR-034)
-- ============================================================================
GRANT UPDATE ("payment_mode", "contracted_at", "contracted_by_kind", "contracted_by_id") ON "cargo_orders" TO yebo_app;
GRANT UPDATE ("cargo_allow_pay_at_destination") ON "tenant_settings" TO yebo_app;

-- ============================================================================
-- Permiso de la contratación (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'cargo.contract', 'CARGO',
   'Contratar la carga y los vehículos cotizados y registrar su pago', false, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "permissions" SET "description" = 'Configurar la vigencia y los términos de las cotizaciones de carga, y el pago en destino',
                         "updated_at" = now()
 WHERE "code" = 'cargo.configure';

UPDATE "role_templates" SET
  "permission_codes" = "permission_codes"
    || ARRAY(SELECT c FROM unnest(ARRAY['cargo.contract']) c WHERE NOT (c = ANY ("permission_codes"))),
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
       WHERE p.code = 'cargo.contract'
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
