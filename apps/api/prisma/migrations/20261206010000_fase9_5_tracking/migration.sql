-- Fase 9.5 · Seguimiento (data-dictionary §9; plan de la Fase 9: F9-Q10).
--   tracking_events: cada cambio de estado de un envío y de sus bultos, con su lugar. Lo escriben los triggers (SECURITY
--     INVOKER, ADR-034); nadie lo inserta a mano, ni cambia, ni se borra. Las encomiendas ya recibidas empiezan con su
--     recepción y su estado de hoy.
--
-- Reversión (como yebo_owner; se pierde el historial):
--   DROP TRIGGER shipments_tracking ON "shipments"; DROP TABLE "tracking_events";
--   DROP FUNCTION tracking_events_guard(), shipments_tracking();
--   -- shipment_packages_shipment(): volver a la de la 20261203010000_fase9_3_transfers.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261206010000_fase9_5_tracking';

-- CreateTable
CREATE TABLE "tracking_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "package_id" UUID,
    "shipment_status" "shipment_status",
    "package_status" "package_status",
    "warehouse_id" UUID,
    "location_id" UUID,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "tracking_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "tracking_events_tenant_id_package_id_idx" ON "tracking_events"("tenant_id", "package_id");

-- CreateIndex
CREATE INDEX "tracking_events_tenant_id_warehouse_id_idx" ON "tracking_events"("tenant_id", "warehouse_id");

-- CreateIndex
CREATE INDEX "tracking_events_tenant_id_location_id_idx" ON "tracking_events"("tenant_id", "location_id");

-- CreateIndex
CREATE UNIQUE INDEX "tracking_events_tenant_id_id_key" ON "tracking_events"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "tracking_events_tenant_id_shipment_id_seq_key" ON "tracking_events"("tenant_id", "shipment_id", "seq");

-- AddForeignKey
ALTER TABLE "tracking_events" ADD CONSTRAINT "tracking_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tracking_events" ADD CONSTRAINT "tracking_events_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tracking_events" ADD CONSTRAINT "tracking_events_tenant_id_package_id_fkey" FOREIGN KEY ("tenant_id", "package_id") REFERENCES "shipment_packages"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tracking_events" ADD CONSTRAINT "tracking_events_tenant_id_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "tracking_events" ADD CONSTRAINT "tracking_events_tenant_id_location_id_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "locations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ============================================================================
-- Reglas de cada fila
-- ============================================================================
ALTER TABLE "tracking_events"
  ADD CONSTRAINT "tracking_events_subject" CHECK (
    "seq" >= 1 AND num_nonnulls("shipment_status", "package_status") = 1
    AND ("package_id" IS NULL) = ("package_status" IS NULL));

-- ============================================================================
-- Encomiendas ya recibidas: su recepción y, si ya cambió, su estado de hoy (tenant a tenant, por el RLS forzado)
-- ============================================================================
DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM "tenants" LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO tracking_events (id, tenant_id, shipment_id, seq, shipment_status, location_id, occurred_at)
      SELECT gen_random_uuid(), s.tenant_id, s.id, 1, 'RECEIVED', b.location_id, s.received_at
        FROM shipments s JOIN branches b ON b.tenant_id = s.tenant_id AND b.id = s.origin_branch_id
       WHERE s.tenant_id = t;
    INSERT INTO tracking_events (id, tenant_id, shipment_id, seq, shipment_status, location_id, occurred_at)
      SELECT gen_random_uuid(), s.tenant_id, s.id, 2, s.status,
             CASE WHEN s.status IN ('READY_FOR_PICKUP', 'DELIVERED') THEN b.location_id END, now()
        FROM shipments s JOIN branches b ON b.tenant_id = s.tenant_id AND b.id = s.destination_branch_id
       WHERE s.tenant_id = t AND s.status <> 'RECEIVED';
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

-- ============================================================================
-- El historial solo lo escriben los triggers, y solo se agrega
-- ============================================================================
CREATE FUNCTION tracking_events_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Profundidad 1: la inserción viene de fuera, no de un trigger.
  IF TG_OP <> 'INSERT' OR pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'El historial lo escribe la base y solo se agrega (tracking_events)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER tracking_events_guard BEFORE INSERT OR UPDATE OR DELETE ON "tracking_events"
  FOR EACH ROW EXECUTE FUNCTION tracking_events_guard();

-- El envío: al recibirlo y con cada cambio de estado (su fila ya está bloqueada). El lugar es el del último bulto que se movió.
CREATE FUNCTION shipments_tracking() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  wid uuid; lid uuid; n int; at timestamptz;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT w.id, b.location_id INTO wid, lid
      FROM branches b LEFT JOIN warehouses w ON w.tenant_id = b.tenant_id AND w.branch_id = b.id AND w.kind = 'AGENCY'
     WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.origin_branch_id;
    n := 1; at := NEW.received_at;
  ELSIF NEW.status = OLD.status THEN RETURN NULL;
  ELSE
    SELECT max(e.seq) + 1 INTO n FROM tracking_events e WHERE e.tenant_id = NEW.tenant_id AND e.shipment_id = NEW.id;
    SELECT e.warehouse_id, e.location_id INTO wid, lid FROM tracking_events e
     WHERE e.tenant_id = NEW.tenant_id AND e.shipment_id = NEW.id AND e.package_id IS NOT NULL
     ORDER BY e.seq DESC LIMIT 1;
    at := now();
  END IF;
  INSERT INTO tracking_events (id, tenant_id, shipment_id, seq, shipment_status, warehouse_id, location_id, occurred_at)
    VALUES (gen_random_uuid(), NEW.tenant_id, NEW.id, n, NEW.status, wid, lid, at);
  RETURN NULL;
END $$;
CREATE TRIGGER shipments_tracking AFTER INSERT OR UPDATE ON "shipments"
  FOR EACH ROW EXECUTE FUNCTION shipments_tracking();

-- El bulto (9.3): primero su evento, después el estado de su envío. Al salir, el lugar es de donde salió.
CREATE OR REPLACE FUNCTION shipment_packages_shipment() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE wid uuid := coalesce(NEW.current_warehouse_id, OLD.current_warehouse_id);
BEGIN
  -- El envío, bloqueado: el orden de sus eventos no se repite.
  PERFORM 1 FROM shipments WHERE tenant_id = NEW.tenant_id AND id = NEW.shipment_id FOR UPDATE;
  IF (NEW.status, NEW.current_warehouse_id) IS DISTINCT FROM (OLD.status, OLD.current_warehouse_id) THEN
    INSERT INTO tracking_events (id, tenant_id, shipment_id, seq, package_id, package_status, warehouse_id, location_id, occurred_at)
      SELECT gen_random_uuid(), NEW.tenant_id, NEW.shipment_id,
             (SELECT coalesce(max(e.seq), 0) + 1 FROM tracking_events e
               WHERE e.tenant_id = NEW.tenant_id AND e.shipment_id = NEW.shipment_id),
             NEW.id, NEW.status, wid, coalesce(w.location_id, b.location_id), now()
        FROM (SELECT 1) one
        LEFT JOIN warehouses w ON w.tenant_id = NEW.tenant_id AND w.id = wid
        LEFT JOIN branches b ON b.tenant_id = w.tenant_id AND b.id = w.branch_id;
  END IF;
  UPDATE shipments SET status = status WHERE tenant_id = NEW.tenant_id AND id = NEW.shipment_id;
  RETURN NULL;
END $$;

-- ============================================================================
-- RLS forzado y privilegios (ADR-003, ADR-025, ADR-034)
-- ============================================================================
ALTER TABLE "tracking_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "tracking_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "tracking_events"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT ON "tracking_events" TO yebo_app;
