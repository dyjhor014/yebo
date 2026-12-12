-- Fase 10.3a · Carga, descarga y seguimiento de la carga (main-flows F6; data-dictionary §10; plan de la Fase 10:
-- F10-Q11 y F10-Q15).
--   cargo_loadings: cada carga (en la parada de origen de la asignación, con el viaje ahí y antes de que salga), carga
--     deshecha (con motivo, antes de que salga) y descarga (en la parada de destino, con el viaje ya llegado). Solo se
--     agrega; al insertarla, la base fija loaded_at / unloaded_at de la asignación (nadie más los cambia) y escribe el
--     seguimiento. Solo se carga una asignación confirmada; una cargada no se libera.
--   cargo_tracking_events: cada cambio de estado del pedido y cada carga o descarga de sus renglones, con su lugar. Lo
--     escriben los triggers (SECURITY INVOKER, ADR-034); nadie lo inserta a mano, ni cambia, ni se borra. Los pedidos ya
--     registrados empiezan con su registro y su estado de hoy.
--   cargo_orders: de CONTRACTED a UNLOADED el estado sale de sus renglones (cargo_order_progress): el más atrasado
--     manda. CONTRACTED si a alguno le falta viaje; SCHEDULED si alguno no está cargado; LOADED si alguno está cargado y
--     su viaje no salió; IN_TRANSIT si alguno no está descargado; UNLOADED si todos lo están. Se comprueba al cerrar la
--     transacción (comprobación diferida). DELIVERED llega con la 10.3b.
--   Permiso cargo.load, en la plantilla Administrador.
--
-- Reversión (como yebo_owner; se pierden las cargas, las descargas y el seguimiento de la carga; antes, desactivar
-- FORCE RLS o ir tenant a tenant):
--   -- Devolver a SCHEDULED los pedidos LOADED, IN_TRANSIT o UNLOADED (con cargo_orders_guard desactivado).
--   DROP TRIGGER cargo_orders_tracking ON "cargo_orders";
--   DROP TABLE "cargo_tracking_events"; DROP TABLE "cargo_loadings";
--   DROP FUNCTION cargo_tracking_events_guard(), cargo_orders_tracking(), cargo_loadings_guard(), cargo_loadings_apply(),
--     cargo_order_progress(uuid, uuid);
--   ALTER TABLE "cargo_assignments" DROP CONSTRAINT "cargo_assignments_loading",
--     DROP COLUMN "loaded_at", DROP COLUMN "unloaded_at";
--   DROP TYPE "cargo_loading_event";
--   -- cargo_orders_guard(), cargo_order_complete_check(), cargo_assignments_guard() y
--   --   cargo_assignment_consistency_check(): volver a las de la 20261212010000_fase10_2b_cargo_assignments.
--   -- Permiso: quitarlo de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261213010000_fase10_3a_cargo_loading';

-- CreateEnum
CREATE TYPE "cargo_loading_event" AS ENUM ('LOADED', 'UNLOADED', 'LOAD_REVERTED');

-- AlterTable
ALTER TABLE "cargo_assignments" ADD COLUMN     "loaded_at" TIMESTAMPTZ(6),
ADD COLUMN     "unloaded_at" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "cargo_loadings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "assignment_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "trip_id" UUID NOT NULL,
    "seq" SMALLINT NOT NULL DEFAULT 0,
    "stop_seq" SMALLINT NOT NULL,
    "event" "cargo_loading_event" NOT NULL,
    "notes" TEXT,
    "recorded_by_kind" "membership_change_actor" NOT NULL,
    "recorded_by_id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "cargo_loadings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cargo_tracking_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "item_id" UUID,
    "order_status" "cargo_order_status",
    "loading_event" "cargo_loading_event",
    "trip_id" UUID,
    "location_id" UUID,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "cargo_tracking_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "cargo_loadings_tenant_id_order_id_idx" ON "cargo_loadings"("tenant_id", "order_id");

-- CreateIndex
CREATE INDEX "cargo_loadings_tenant_id_trip_id_stop_seq_idx" ON "cargo_loadings"("tenant_id", "trip_id", "stop_seq");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_loadings_tenant_id_id_key" ON "cargo_loadings"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_loadings_tenant_id_assignment_id_seq_key" ON "cargo_loadings"("tenant_id", "assignment_id", "seq");

-- CreateIndex
CREATE INDEX "cargo_tracking_events_tenant_id_order_id_item_id_idx" ON "cargo_tracking_events"("tenant_id", "order_id", "item_id");

-- CreateIndex
CREATE INDEX "cargo_tracking_events_tenant_id_trip_id_idx" ON "cargo_tracking_events"("tenant_id", "trip_id");

-- CreateIndex
CREATE INDEX "cargo_tracking_events_tenant_id_location_id_idx" ON "cargo_tracking_events"("tenant_id", "location_id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_tracking_events_tenant_id_id_key" ON "cargo_tracking_events"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "cargo_tracking_events_tenant_id_order_id_seq_key" ON "cargo_tracking_events"("tenant_id", "order_id", "seq");

-- AddForeignKey
ALTER TABLE "cargo_loadings" ADD CONSTRAINT "cargo_loadings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_loadings" ADD CONSTRAINT "cargo_loadings_tenant_id_assignment_id_fkey" FOREIGN KEY ("tenant_id", "assignment_id") REFERENCES "cargo_assignments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_loadings" ADD CONSTRAINT "cargo_loadings_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "cargo_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_loadings" ADD CONSTRAINT "cargo_loadings_tenant_id_trip_id_fkey" FOREIGN KEY ("tenant_id", "trip_id") REFERENCES "trips"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_tracking_events" ADD CONSTRAINT "cargo_tracking_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_tracking_events" ADD CONSTRAINT "cargo_tracking_events_tenant_id_order_id_fkey" FOREIGN KEY ("tenant_id", "order_id") REFERENCES "cargo_orders"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_tracking_events" ADD CONSTRAINT "cargo_tracking_events_tenant_id_order_id_item_id_fkey" FOREIGN KEY ("tenant_id", "order_id", "item_id") REFERENCES "cargo_items"("tenant_id", "order_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_tracking_events" ADD CONSTRAINT "cargo_tracking_events_tenant_id_trip_id_fkey" FOREIGN KEY ("tenant_id", "trip_id") REFERENCES "trips"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "cargo_tracking_events" ADD CONSTRAINT "cargo_tracking_events_tenant_id_location_id_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "locations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ============================================================================
-- Reglas de cada fila
-- ============================================================================

-- Las notas, cortas; el motivo, obligatorio al deshacer una carga.
ALTER TABLE "cargo_loadings"
  ADD CONSTRAINT "cargo_loadings_state" CHECK (
    "stop_seq" >= 0
    AND ("notes" IS NULL OR length(trim("notes")) BETWEEN 3 AND 500)
    AND ("event" <> 'LOAD_REVERTED' OR "notes" IS NOT NULL));

-- Solo se carga una asignación confirmada, y se descarga después de cargarla; cargada, sigue confirmada (no se libera).
ALTER TABLE "cargo_assignments"
  ADD CONSTRAINT "cargo_assignments_loading" CHECK (
    ("unloaded_at" IS NULL OR "loaded_at" IS NOT NULL)
    AND ("loaded_at" IS NULL OR "status" = 'CONFIRMED'));

-- Un evento es del pedido (con su estado) o de un renglón (con su carga o descarga, en un viaje).
ALTER TABLE "cargo_tracking_events"
  ADD CONSTRAINT "cargo_tracking_events_subject" CHECK (
    "seq" >= 1 AND num_nonnulls("order_status", "loading_event") = 1
    AND ("item_id" IS NULL) = ("loading_event" IS NULL)
    AND ("loading_event" IS NULL) = ("trip_id" IS NULL));

-- ============================================================================
-- Pedidos ya registrados: su registro y, si ya cambió, su estado de hoy (tenant a tenant, por el RLS forzado)
-- ============================================================================
DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM "tenants" LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO cargo_tracking_events (id, tenant_id, order_id, seq, order_status, location_id, occurred_at)
      SELECT gen_random_uuid(), o.tenant_id, o.id, 1, 'REQUESTED', b.location_id, o.requested_at
        FROM cargo_orders o JOIN branches b ON b.tenant_id = o.tenant_id AND b.id = o.origin_branch_id
       WHERE o.tenant_id = t;
    INSERT INTO cargo_tracking_events (id, tenant_id, order_id, seq, order_status, location_id, occurred_at)
      SELECT gen_random_uuid(), o.tenant_id, o.id, 2, o.status,
             CASE WHEN o.status <> 'CANCELLED' THEN b.location_id END, now()
        FROM cargo_orders o JOIN branches b ON b.tenant_id = o.tenant_id AND b.id = o.origin_branch_id
       WHERE o.tenant_id = t AND o.status <> 'REQUESTED';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

-- ============================================================================
-- El seguimiento solo lo escriben los triggers, y solo se agrega
-- ============================================================================
CREATE FUNCTION cargo_tracking_events_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Profundidad 1: la inserción viene de fuera, no de un trigger.
  IF TG_OP <> 'INSERT' OR pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'El seguimiento de la carga lo escribe la base y solo se agrega (cargo_tracking_events)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER cargo_tracking_events_guard BEFORE INSERT OR UPDATE OR DELETE ON "cargo_tracking_events"
  FOR EACH ROW EXECUTE FUNCTION cargo_tracking_events_guard();

-- El pedido: al registrarlo y con cada cambio de estado (su fila ya está bloqueada). El lugar es el de la última carga o
-- descarga de sus renglones o, si aún no hay, el origen; anulado, ninguno.
CREATE FUNCTION cargo_orders_tracking() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  lid uuid; n int; at timestamptz;
BEGIN
  IF TG_OP = 'INSERT' THEN
    n := 1; at := NEW.requested_at;
  ELSIF NEW.status = OLD.status THEN RETURN NULL;
  ELSE
    SELECT max(e.seq) + 1 INTO n FROM cargo_tracking_events e WHERE e.tenant_id = NEW.tenant_id AND e.order_id = NEW.id;
    SELECT e.location_id INTO lid FROM cargo_tracking_events e
     WHERE e.tenant_id = NEW.tenant_id AND e.order_id = NEW.id AND e.item_id IS NOT NULL
     ORDER BY e.seq DESC LIMIT 1;
    at := now();
  END IF;
  IF lid IS NULL AND NEW.status <> 'CANCELLED' THEN
    SELECT b.location_id INTO lid FROM branches b WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.origin_branch_id;
  END IF;
  IF NEW.status = 'CANCELLED' THEN lid := NULL; END IF;
  INSERT INTO cargo_tracking_events (id, tenant_id, order_id, seq, order_status, location_id, occurred_at)
    VALUES (gen_random_uuid(), NEW.tenant_id, NEW.id, n, NEW.status, lid, at);
  RETURN NULL;
END $$;
CREATE TRIGGER cargo_orders_tracking AFTER INSERT OR UPDATE ON "cargo_orders"
  FOR EACH ROW EXECUTE FUNCTION cargo_orders_tracking();

-- ============================================================================
-- Carga, carga deshecha y descarga
-- ============================================================================

-- Solo se agrega. Una asignación confirmada se carga en su parada de origen, con el viaje ahí (ya llegó, salvo en la
-- primera) y antes de que salga; la carga se deshace (con motivo) antes de que salga; se descarga en su parada de
-- destino, con el viaje ya llegado. El orden dentro de la asignación lo fija la base.
CREATE FUNCTION cargo_loadings_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  a cargo_assignments%ROWTYPE;
  s trip_stops%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Una carga o descarga no cambia ni se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT * INTO a FROM cargo_assignments WHERE tenant_id = NEW.tenant_id AND id = NEW.assignment_id FOR UPDATE;
  IF a.order_id <> NEW.order_id OR a.trip_id <> NEW.trip_id THEN
    RAISE EXCEPTION 'La carga o descarga es del pedido y del viaje de su asignación' USING ERRCODE = 'check_violation';
  END IF;
  IF a.status <> 'CONFIRMED' THEN
    RAISE EXCEPTION 'Solo se carga y se descarga una asignación confirmada' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.event = 'UNLOADED' AND NEW.stop_seq <> a.to_seq) OR (NEW.event <> 'UNLOADED' AND NEW.stop_seq <> a.from_seq) THEN
    RAISE EXCEPTION 'Se carga en la parada de origen de la asignación y se descarga en la de destino'
      USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO s FROM trip_stops WHERE tenant_id = NEW.tenant_id AND trip_id = NEW.trip_id AND seq = NEW.stop_seq;
  IF NEW.event = 'LOADED' AND (a.loaded_at IS NOT NULL OR s.actual_departure_at IS NOT NULL
                               OR (NEW.stop_seq > 0 AND s.actual_arrival_at IS NULL)) THEN
    RAISE EXCEPTION 'Se carga una vez, con el viaje en la parada y antes de que salga' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.event = 'LOAD_REVERTED' AND (a.loaded_at IS NULL OR a.unloaded_at IS NOT NULL
                                      OR s.actual_departure_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Una carga se deshace antes de que el viaje salga' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.event = 'UNLOADED' AND (a.loaded_at IS NULL OR a.unloaded_at IS NOT NULL OR s.actual_arrival_at IS NULL) THEN
    RAISE EXCEPTION 'Se descarga una vez lo cargado, con el viaje ya llegado' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(max(l.seq), 0) + 1 INTO NEW.seq FROM cargo_loadings l
   WHERE l.tenant_id = NEW.tenant_id AND l.assignment_id = NEW.assignment_id;
  RETURN NEW;
END $$;
CREATE TRIGGER cargo_loadings_guard BEFORE INSERT OR UPDATE OR DELETE ON "cargo_loadings"
  FOR EACH ROW EXECUTE FUNCTION cargo_loadings_guard();

-- Fija la carga o la descarga en la asignación y escribe el seguimiento del renglón, en el lugar de la parada.
CREATE FUNCTION cargo_loadings_apply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- El pedido, bloqueado: el orden de sus eventos no se repite.
  PERFORM 1 FROM cargo_orders WHERE tenant_id = NEW.tenant_id AND id = NEW.order_id FOR UPDATE;
  UPDATE cargo_assignments SET
    loaded_at = CASE NEW.event WHEN 'LOADED' THEN NEW.occurred_at WHEN 'LOAD_REVERTED' THEN NULL ELSE loaded_at END,
    unloaded_at = CASE WHEN NEW.event = 'UNLOADED' THEN NEW.occurred_at ELSE unloaded_at END
   WHERE tenant_id = NEW.tenant_id AND id = NEW.assignment_id;
  INSERT INTO cargo_tracking_events (id, tenant_id, order_id, seq, item_id, loading_event, trip_id, location_id, occurred_at)
    SELECT gen_random_uuid(), NEW.tenant_id, NEW.order_id,
           (SELECT coalesce(max(e.seq), 0) + 1 FROM cargo_tracking_events e
             WHERE e.tenant_id = NEW.tenant_id AND e.order_id = NEW.order_id),
           a.item_id, NEW.event, NEW.trip_id, s.location_id, NEW.occurred_at
      FROM cargo_assignments a
      JOIN trip_stops s ON s.tenant_id = a.tenant_id AND s.trip_id = a.trip_id AND s.seq = NEW.stop_seq
     WHERE a.tenant_id = NEW.tenant_id AND a.id = NEW.assignment_id;
  RETURN NULL;
END $$;
CREATE TRIGGER cargo_loadings_apply AFTER INSERT ON "cargo_loadings"
  FOR EACH ROW EXECUTE FUNCTION cargo_loadings_apply();

-- Como en la 10.2b y, además: la carga y la descarga solo las fija la base (desde cargo_loadings); una cargada no se
-- libera (CHECK cargo_assignments_loading).
CREATE OR REPLACE FUNCTION cargo_assignments_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Una asignación de carga no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('PLANNED', 'CONFIRMED') OR (NEW.status = 'PLANNED') <> NEW.needs_approval
       OR NEW.loaded_at IS NOT NULL OR NEW.unloaded_at IS NOT NULL THEN
      RAISE EXCEPTION 'Una asignación de carga nace planificada si exige aprobación, y confirmada si no'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'decided_at' - 'decided_by_kind' - 'decided_by_id' - 'decision_reason'
        - 'released_at' - 'released_by_kind' - 'released_by_id' - 'release_reason' - 'loaded_at' - 'unloaded_at')
     <> (to_jsonb(OLD) - 'status' - 'decided_at' - 'decided_by_kind' - 'decided_by_id' - 'decision_reason'
        - 'released_at' - 'released_by_kind' - 'released_by_id' - 'release_reason' - 'loaded_at' - 'unloaded_at') THEN
    RAISE EXCEPTION 'De una asignación de carga solo cambian su estado, su decisión, su liberación, su carga y su descarga'
      USING ERRCODE = 'check_violation';
  END IF;
  -- Profundidad 1: el cambio viene de fuera, no del trigger de cargo_loadings.
  IF (NEW.loaded_at, NEW.unloaded_at) IS DISTINCT FROM (OLD.loaded_at, OLD.unloaded_at) AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'La carga y la descarga se anotan en cargo_loadings' USING ERRCODE = 'insufficient_privilege';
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

-- ============================================================================
-- El estado del pedido, de contratado a descargado, sale de sus renglones
-- ============================================================================

-- El renglón más atrasado manda (de un pedido con renglones; sin asignación activa cuenta como sin viaje).
CREATE FUNCTION cargo_order_progress(p_tenant uuid, p_order uuid) RETURNS cargo_order_status
LANGUAGE sql STABLE AS $$
  SELECT CASE
           WHEN bool_or(a.id IS NULL) THEN 'CONTRACTED'
           WHEN bool_or(a.loaded_at IS NULL) THEN 'SCHEDULED'
           WHEN bool_or(s.actual_departure_at IS NULL) THEN 'LOADED'
           WHEN bool_or(a.unloaded_at IS NULL) THEN 'IN_TRANSIT'
           ELSE 'UNLOADED'
         END::cargo_order_status
    FROM cargo_items i
    LEFT JOIN cargo_assignments a
      ON a.tenant_id = i.tenant_id AND a.item_id = i.id AND a.status IN ('PLANNED', 'CONFIRMED')
    LEFT JOIN trip_stops s ON s.tenant_id = a.tenant_id AND s.trip_id = a.trip_id AND s.seq = a.from_seq
   WHERE i.tenant_id = p_tenant AND i.order_id = p_order
$$;

-- Como en la 10.2b y, además: de CONTRACTED a UNLOADED el estado va y viene según sus renglones (lo comprueba la
-- comprobación diferida). No se borra.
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
        AND NEW.status IN ('CONTRACTED', 'SCHEDULED', 'LOADED', 'IN_TRANSIT', 'UNLOADED'))) THEN
    RAISE EXCEPTION 'Un pedido de carga no pasa de % a %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- Como en la 10.2b, con el estado de la carga en lugar de solo el programado.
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
  -- La venta: una línea activa con pago en origen; ninguna con pago en destino (hasta la 10.3b) ni sin contratar.
  SELECT count(*) INTO n FROM sale_lines l
   WHERE l.tenant_id = o.tenant_id AND l.cargo_order_id = oid AND l.status = 'ACTIVE';
  IF (o.contracted_at IS NULL AND n <> 0)
     OR (o.contracted_at IS NOT NULL AND o.status <> 'CANCELLED'
         AND n <> CASE WHEN o.payment_mode = 'ORIGIN' THEN 1 ELSE 0 END) THEN
    RAISE EXCEPTION 'La venta del pedido de carga no coincide con su contratación'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'cargo_orders_sale';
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

-- Como en la 10.2b: también los pedidos cargados, en viaje o descargados tienen asignaciones activas.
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
    IF ostatus NOT IN ('CONTRACTED', 'SCHEDULED', 'LOADED', 'IN_TRANSIT', 'UNLOADED') THEN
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

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "cargo_loadings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cargo_loadings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cargo_loadings"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "cargo_tracking_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "cargo_tracking_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "cargo_tracking_events"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034): los triggers son SECURITY INVOKER
-- ============================================================================
GRANT SELECT, INSERT ON "cargo_loadings" TO yebo_app;
GRANT SELECT, INSERT ON "cargo_tracking_events" TO yebo_app;
GRANT UPDATE ("loaded_at", "unloaded_at") ON "cargo_assignments" TO yebo_app;
-- El servicio y la comprobación diferida calculan el estado del pedido con ella (SECURITY INVOKER: respeta el RLS).
GRANT EXECUTE ON FUNCTION cargo_order_progress(uuid, uuid) TO yebo_app;

-- ============================================================================
-- Permiso de la carga y la descarga (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'cargo.load', 'CARGO',
   'Anotar la carga y la descarga de la carga y los vehículos en cada parada del viaje', false, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET
  "permission_codes" = "permission_codes"
    || ARRAY(SELECT c FROM unnest(ARRAY['cargo.load']) c WHERE NOT (c = ANY ("permission_codes"))),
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
       WHERE p.code IN ('cargo.load')
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
