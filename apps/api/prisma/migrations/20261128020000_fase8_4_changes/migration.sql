-- Fase 8.4 · Anulación y cambio de boletos (F8-Q7 del responsable, 2026-11-25; etapa autorizada el 2026-11-28).
--   tickets: anulado (CANCELLED) o cambiado (EXCHANGED, con el boleto que lo reemplaza), con cuándo, quién y por qué.
--     De ISSUED solo pasa a esos dos estados (el embarque, 8.5, sumará los suyos).
--   bookings.replaces_booking_id: la reserva que nace de un cambio. Nace CONFIRMED, con la MISMA venta que la anterior.
--   sale_lines.replaces_line_id: la línea del pasajero cambiado conserva el importe pagado de la que reemplaza (sin
--     aumento de precio ni devolución en esta fase): la venta no gana ni pierde importe.
--   Coherencia al cierre de la transacción: un pasajero anulado no tiene boleto vigente ni línea activa.
--   Sin reembolsos (Fase 11): lo anulado queda como líneas CANCELLED; los pagos no cambian.
--   Permisos tickets.cancel (sensible) y tickets.exchange, en la plantilla Administrador y sus roles.
--
-- Reversión (como yebo_owner; se pierde el historial de anulaciones y cambios: antes, revisar los boletos CANCELLED y
--   EXCHANGED y las reservas con replaces_booking_id, que sin estas columnas quedan sin su origen):
--   DROP TRIGGER "booking_items_cancelled_check" ON "booking_items"; DROP FUNCTION booking_items_cancelled_check();
--   DROP TRIGGER "sale_lines_insert_guard" ON "sale_lines"; DROP FUNCTION sale_lines_insert_guard();
--   DROP TRIGGER "bookings_insert_guard" ON "bookings"; DROP FUNCTION bookings_insert_guard();
--   -- bookings_guard(), tickets_guard() y sale_lines_guard(): volver a las de la 20261127010000_fase8_3_tickets.
--   ALTER TABLE "tickets" DROP CONSTRAINT "tickets_closed", DROP COLUMN "replaced_by_ticket_id", DROP COLUMN "closed_at",
--     DROP COLUMN "closed_by_kind", DROP COLUMN "closed_by_id", DROP COLUMN "close_reason";
--   ALTER TABLE "sale_lines" DROP COLUMN "replaces_line_id"; ALTER TABLE "bookings" DROP COLUMN "replaces_booking_id";
--   REVOKE UPDATE ("status") ON "sales", "sale_lines", "tickets" FROM yebo_app;
--   -- Permisos: quitarlos de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261128020000_fase8_4_changes';
-- AlterTable
ALTER TABLE "bookings" ADD COLUMN     "replaces_booking_id" UUID;

-- AlterTable
ALTER TABLE "sale_lines" ADD COLUMN     "replaces_line_id" UUID;

-- AlterTable
ALTER TABLE "tickets" ADD COLUMN     "close_reason" TEXT,
ADD COLUMN     "closed_at" TIMESTAMPTZ(6),
ADD COLUMN     "closed_by_id" UUID,
ADD COLUMN     "closed_by_kind" "membership_change_actor",
ADD COLUMN     "replaced_by_ticket_id" UUID;

-- CreateIndex
CREATE INDEX "bookings_tenant_id_replaces_booking_id_idx" ON "bookings"("tenant_id", "replaces_booking_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_lines_tenant_id_replaces_line_id_key" ON "sale_lines"("tenant_id", "replaces_line_id");

-- CreateIndex
CREATE UNIQUE INDEX "tickets_tenant_id_replaced_by_ticket_id_key" ON "tickets"("tenant_id", "replaced_by_ticket_id");

-- AddForeignKey
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_tenant_id_replaces_booking_id_fkey" FOREIGN KEY ("tenant_id", "replaces_booking_id") REFERENCES "bookings"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "sale_lines" ADD CONSTRAINT "sale_lines_tenant_id_replaces_line_id_fkey" FOREIGN KEY ("tenant_id", "replaces_line_id") REFERENCES "sale_lines"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tickets" ADD CONSTRAINT "tickets_tenant_id_replaced_by_ticket_id_fkey" FOREIGN KEY ("tenant_id", "replaced_by_ticket_id") REFERENCES "tickets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ============================================================================
-- Reglas
-- ============================================================================
ALTER TABLE "tickets"
  ADD CONSTRAINT "tickets_closed" CHECK (
    num_nulls("closed_at", "closed_by_kind", "closed_by_id", "close_reason") IN (0, 4)
    AND ("status" IN ('CANCELLED', 'REFUNDED', 'EXCHANGED')) = ("closed_at" IS NOT NULL)
    AND ("status" = 'EXCHANGED') = ("replaced_by_ticket_id" IS NOT NULL)
    AND "replaced_by_ticket_id" IS DISTINCT FROM "id"
    AND ("close_reason" IS NULL OR char_length(btrim("close_reason")) BETWEEN 3 AND 300));

-- Boleto: como en la 8.3 y, además, de ISSUED solo pasa a CANCELLED o EXCHANGED, con su pasajero ya anulado; el que lo
-- reemplaza es un boleto emitido del mismo cliente y la misma venta.
CREATE OR REPLACE FUNCTION tickets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  IF NOT (OLD.status = 'ISSUED' AND NEW.status IN ('CANCELLED', 'EXCHANGED')) THEN
    RAISE EXCEPTION 'Transición de boleto no permitida: % → %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tickets_transition';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM booking_items i
                  WHERE i.tenant_id = NEW.tenant_id AND i.id = NEW.booking_item_id AND i.status = 'CANCELLED') THEN
    RAISE EXCEPTION 'Se cierra el boleto de un pasajero ya anulado'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tickets_item_cancelled';
  END IF;
  IF NEW.status = 'EXCHANGED' AND NOT EXISTS (
       SELECT 1 FROM tickets t
         JOIN booking_items i ON i.tenant_id = t.tenant_id AND i.id = t.booking_item_id
         JOIN bookings b ON b.tenant_id = i.tenant_id AND b.id = i.booking_id
         JOIN booking_items oi ON oi.tenant_id = NEW.tenant_id AND oi.id = NEW.booking_item_id
         JOIN bookings ob ON ob.tenant_id = oi.tenant_id AND ob.id = oi.booking_id
        WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.replaced_by_ticket_id AND t.status = 'ISSUED'
          AND i.customer_id = oi.customer_id AND b.sale_id = ob.sale_id AND b.replaces_booking_id = ob.id) THEN
    RAISE EXCEPTION 'El boleto que reemplaza es del mismo pasajero y de la misma venta'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'tickets_replacement';
  END IF;
  RETURN NEW;
END $$;

-- Reserva: como en la 8.3; la que reemplaza tampoco cambia.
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
      NEW.created_by_kind, NEW.created_by_id, NEW.created_at, NEW.replaces_booking_id)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.code, OLD.channel_id, OLD.hold_expires_at, OLD.currency, OLD.total_amount,
      OLD.created_by_kind, OLD.created_by_id, OLD.created_at, OLD.replaces_booking_id) THEN
    RAISE EXCEPTION 'Una reserva solo cambia de estado' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.sale_id, NEW.confirmed_at, NEW.confirmed_by_kind, NEW.confirmed_by_id)
     IS DISTINCT FROM (OLD.sale_id, OLD.confirmed_at, OLD.confirmed_by_kind, OLD.confirmed_by_id)
     AND NOT (OLD.status = 'HOLD' AND NEW.status = 'CONFIRMED' AND OLD.sale_id IS NULL) THEN
    RAISE EXCEPTION 'La venta de una reserva se registra al confirmarla y no cambia' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Una reserva nace HOLD, o CONFIRMED si reemplaza a otra confirmada de la misma venta y el mismo canal (cambio).
CREATE FUNCTION bookings_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.replaces_booking_id IS NULL AND NEW.status = 'HOLD' THEN RETURN NEW; END IF;
  IF NEW.replaces_booking_id IS NOT NULL AND NEW.status = 'CONFIRMED' AND EXISTS (
       SELECT 1 FROM bookings b
        WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.replaces_booking_id AND b.status = 'CONFIRMED'
          AND b.sale_id = NEW.sale_id AND b.channel_id = NEW.channel_id) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Una reserva nace retenida, o confirmada si reemplaza a otra de la misma venta'
    USING ERRCODE = 'check_violation', CONSTRAINT = 'bookings_born';
END $$;
CREATE TRIGGER bookings_insert_guard BEFORE INSERT ON "bookings"
  FOR EACH ROW EXECUTE FUNCTION bookings_insert_guard();

-- Línea: como en la 8.3; la que reemplaza tampoco cambia.
CREATE OR REPLACE FUNCTION sale_lines_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una línea de venta no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.sale_id, NEW.concept, NEW.description, NEW.quantity, NEW.unit_price, NEW.discount,
      NEW.discount_reason, NEW.line_total, NEW.booking_item_id, NEW.created_at, NEW.replaces_line_id)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.sale_id, OLD.concept, OLD.description, OLD.quantity, OLD.unit_price, OLD.discount,
      OLD.discount_reason, OLD.line_total, OLD.booking_item_id, OLD.created_at, OLD.replaces_line_id)
     OR (NEW.status <> OLD.status AND NOT (OLD.status = 'ACTIVE' AND NEW.status = 'CANCELLED')) THEN
    RAISE EXCEPTION 'Una línea de venta solo se anula' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- La línea que reemplaza a otra (cambio): de la misma venta, ya anulada, y con su mismo importe.
CREATE FUNCTION sale_lines_insert_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  RETURN NEW;
END $$;
CREATE TRIGGER sale_lines_insert_guard BEFORE INSERT ON "sale_lines"
  FOR EACH ROW EXECUTE FUNCTION sale_lines_insert_guard();

-- Al cerrar la transacción: un pasajero anulado no conserva boleto vigente, línea activa ni lugares ocupados.
CREATE FUNCTION booking_items_cancelled_check() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM tickets t WHERE t.tenant_id = NEW.tenant_id AND t.booking_item_id = NEW.id
                AND t.status NOT IN ('CANCELLED', 'REFUNDED', 'EXCHANGED'))
     OR EXISTS (SELECT 1 FROM sale_lines l WHERE l.tenant_id = NEW.tenant_id AND l.booking_item_id = NEW.id
                   AND l.status = 'ACTIVE')
     OR EXISTS (SELECT 1 FROM resource_allocations a WHERE a.tenant_id = NEW.tenant_id AND a.holder_id = NEW.id
                   AND a.status <> 'RELEASED')
     OR EXISTS (SELECT 1 FROM pool_allocations a WHERE a.tenant_id = NEW.tenant_id AND a.holder_id = NEW.id
                   AND a.status <> 'RELEASED') THEN
    RAISE EXCEPTION 'Un pasajero anulado no conserva su boleto, su línea de venta ni su lugar'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'booking_items_cancelled';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER booking_items_cancelled_check AFTER UPDATE ON "booking_items"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (NEW.status = 'CANCELLED') EXECUTE FUNCTION booking_items_cancelled_check();

-- ============================================================================
-- Privilegios (ADR-034)
-- ============================================================================
GRANT UPDATE ("status") ON "sales", "sale_lines" TO yebo_app;
GRANT UPDATE ("status", "replaced_by_ticket_id", "closed_at", "closed_by_kind", "closed_by_id", "close_reason")
  ON "tickets" TO yebo_app;

-- ============================================================================
-- Permisos tickets.cancel y tickets.exchange (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'tickets.cancel', 'PASSENGERS',
   'Anular boletos pagados antes de la salida (libera sus lugares)', true, now()),
  (gen_random_uuid(), 'tickets.exchange', 'PASSENGERS',
   'Cambiar un boleto de viaje, tramo o lugar sin aumento de precio', false, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET
  "permission_codes" = "permission_codes"
    || ARRAY(SELECT c FROM unnest(ARRAY['tickets.cancel', 'tickets.exchange']) c WHERE NOT (c = ANY ("permission_codes"))),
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
       WHERE p.code IN ('tickets.cancel', 'tickets.exchange')
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
