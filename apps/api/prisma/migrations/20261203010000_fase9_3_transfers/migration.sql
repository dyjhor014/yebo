-- Fase 9.3 · Almacenes y traslados (data-dictionary §2 y §9; main-flows F4; plan de la Fase 9: F9-Q7, Q8, Q12 y Q13).
--   warehouses: uno por sucursal (AGENCY, `ALM-<código>`, creado con ella) y los que agregue la empresa.
--   shipment_transfers / shipment_transfer_items: traslado por bulto, en un viaje (ocupa la bodega del tramo, titular
--     TRANSFER) o sin él. Un bulto, en un traslado abierto a la vez (índice único parcial).
--   shipment_incidents: faltante, dañado, perdido o de más; solo se agrega.
--   shipment_packages: dónde está cada bulto; sus medidas se anotan una vez si faltaban. shipments.status se DERIVA de sus
--     bultos (trigger): nadie lo escribe a mano.
--   Al cerrar la transacción (triggers diferidos): el bulto y su traslado cuentan lo mismo, y el estado del traslado
--     cuadra con sus bultos y con lo que ocupa en la bodega.
--   Permisos warehouses.manage, transfers.manage, transfers.receive y transfers.incidents (plantilla Administrador).
--
-- Reversión (como yebo_owner; se pierden los almacenes, los traslados y las incidencias; antes, liberar las
--   pool_allocations de titular TRANSFER y descontar sus contadores):
--   DROP TRIGGER shipments_status ON "shipments"; DROP TRIGGER shipment_packages_guard ON "shipment_packages";
--   DROP TRIGGER shipment_packages_shipment ON "shipment_packages"; DROP TRIGGER shipment_packages_consistent ON "shipment_packages";
--   DROP TABLE "shipment_incidents", "shipment_transfer_items", "shipment_transfers";
--   ALTER TABLE "shipment_packages" DROP COLUMN "status", DROP COLUMN "current_warehouse_id";
--   DROP TABLE "warehouses";
--   DROP FUNCTION shipments_status(), shipment_packages_guard(), shipment_packages_shipment(), package_consistency_check(),
--     shipment_transfers_guard(), transfer_consistency_check(), shipment_transfer_items_guard(), shipment_incidents_guard();
--   CREATE TRIGGER shipments_fixed BEFORE UPDATE OR DELETE ON "shipments" FOR EACH ROW EXECUTE FUNCTION shipment_records_fixed();
--   CREATE TRIGGER shipment_packages_fixed BEFORE UPDATE OR DELETE ON "shipment_packages" FOR EACH ROW EXECUTE FUNCTION shipment_records_fixed();
--   REVOKE UPDATE ("status") ON "shipments" FROM yebo_app;
--   REVOKE UPDATE ("length_cm", "width_cm", "height_cm") ON "shipment_packages" FROM yebo_app;
--   DROP TYPE "warehouse_kind", "package_status", "transfer_status", "transfer_item_status", "shipment_incident_kind";
--   -- Permisos: quitarlos de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261203010000_fase9_3_transfers';

-- CreateEnum
CREATE TYPE "warehouse_kind" AS ENUM ('AGENCY', 'SORTING_CENTER', 'DEPOT');

-- CreateEnum
CREATE TYPE "package_status" AS ENUM ('STORED', 'IN_TRANSIT', 'MISSING', 'LOST');

-- CreateEnum
CREATE TYPE "transfer_status" AS ENUM ('DRAFT', 'READY', 'IN_TRANSIT', 'RECEIVED', 'PARTIALLY_RECEIVED', 'INCIDENT', 'CANCELLED');

-- CreateEnum
CREATE TYPE "transfer_item_status" AS ENUM ('PENDING', 'RECEIVED', 'DAMAGED', 'MISSING', 'LOST', 'EXTRA', 'FOUND', 'CANCELLED');

-- CreateEnum
CREATE TYPE "shipment_incident_kind" AS ENUM ('DAMAGED', 'MISSING', 'LOST', 'EXTRA');

-- AlterTable
ALTER TABLE "shipment_packages" ADD COLUMN     "current_warehouse_id" UUID,
ADD COLUMN     "status" "package_status" NOT NULL DEFAULT 'STORED';

-- CreateTable
CREATE TABLE "warehouses" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "warehouse_kind" NOT NULL,
    "branch_id" UUID,
    "location_id" UUID,
    "archived_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "warehouses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_transfers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "origin_warehouse_id" UUID NOT NULL,
    "destination_warehouse_id" UUID NOT NULL,
    "status" "transfer_status" NOT NULL DEFAULT 'DRAFT',
    "trip_id" UUID,
    "from_seq" INTEGER,
    "to_seq" INTEGER,
    "zone_code" TEXT,
    "carrier" TEXT,
    "observations" TEXT,
    "created_by_kind" "membership_change_actor" NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatched_at" TIMESTAMPTZ(6),
    "dispatched_by_kind" "membership_change_actor",
    "dispatched_by_id" UUID,
    "closed_at" TIMESTAMPTZ(6),
    "closed_by_kind" "membership_change_actor",
    "closed_by_id" UUID,
    "cancel_reason" TEXT,

    CONSTRAINT "shipment_transfers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_transfer_items" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "transfer_id" UUID NOT NULL,
    "package_id" UUID NOT NULL,
    "status" "transfer_item_status" NOT NULL DEFAULT 'PENDING',
    "damaged" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "received_at" TIMESTAMPTZ(6),
    "closed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_transfer_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_incidents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "package_id" UUID NOT NULL,
    "transfer_id" UUID NOT NULL,
    "kind" "shipment_incident_kind" NOT NULL,
    "notes" TEXT,
    "reported_by_kind" "membership_change_actor" NOT NULL,
    "reported_by_id" UUID NOT NULL,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "shipment_incidents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "warehouses_tenant_id_branch_id_idx" ON "warehouses"("tenant_id", "branch_id");

-- CreateIndex
CREATE INDEX "warehouses_tenant_id_location_id_idx" ON "warehouses"("tenant_id", "location_id");

-- CreateIndex
CREATE UNIQUE INDEX "warehouses_tenant_id_id_key" ON "warehouses"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "warehouses_tenant_id_code_key" ON "warehouses"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "shipment_transfers_tenant_id_origin_warehouse_id_idx" ON "shipment_transfers"("tenant_id", "origin_warehouse_id");

-- CreateIndex
CREATE INDEX "shipment_transfers_tenant_id_destination_warehouse_id_idx" ON "shipment_transfers"("tenant_id", "destination_warehouse_id");

-- CreateIndex
CREATE INDEX "shipment_transfers_tenant_id_trip_id_idx" ON "shipment_transfers"("tenant_id", "trip_id");

-- CreateIndex
CREATE INDEX "shipment_transfers_tenant_id_created_at_idx" ON "shipment_transfers"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_transfers_tenant_id_id_key" ON "shipment_transfers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_transfers_tenant_id_code_key" ON "shipment_transfers"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "shipment_transfer_items_tenant_id_package_id_idx" ON "shipment_transfer_items"("tenant_id", "package_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_transfer_items_tenant_id_id_key" ON "shipment_transfer_items"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_transfer_items_tenant_id_transfer_id_package_id_key" ON "shipment_transfer_items"("tenant_id", "transfer_id", "package_id");

-- CreateIndex
CREATE INDEX "shipment_incidents_tenant_id_shipment_id_idx" ON "shipment_incidents"("tenant_id", "shipment_id");

-- CreateIndex
CREATE INDEX "shipment_incidents_tenant_id_package_id_idx" ON "shipment_incidents"("tenant_id", "package_id");

-- CreateIndex
CREATE INDEX "shipment_incidents_tenant_id_transfer_id_idx" ON "shipment_incidents"("tenant_id", "transfer_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_incidents_tenant_id_id_key" ON "shipment_incidents"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "shipment_packages_tenant_id_current_warehouse_id_idx" ON "shipment_packages"("tenant_id", "current_warehouse_id");

-- AddForeignKey
ALTER TABLE "shipment_packages" ADD CONSTRAINT "shipment_packages_tenant_id_current_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "current_warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_tenant_id_branch_id_fkey" FOREIGN KEY ("tenant_id", "branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_tenant_id_location_id_fkey" FOREIGN KEY ("tenant_id", "location_id") REFERENCES "locations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_transfers" ADD CONSTRAINT "shipment_transfers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_transfers" ADD CONSTRAINT "shipment_transfers_tenant_id_origin_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "origin_warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_transfers" ADD CONSTRAINT "shipment_transfers_tenant_id_destination_warehouse_id_fkey" FOREIGN KEY ("tenant_id", "destination_warehouse_id") REFERENCES "warehouses"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_transfers" ADD CONSTRAINT "shipment_transfers_tenant_id_trip_id_fkey" FOREIGN KEY ("tenant_id", "trip_id") REFERENCES "trips"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_transfer_items" ADD CONSTRAINT "shipment_transfer_items_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_transfer_items" ADD CONSTRAINT "shipment_transfer_items_tenant_id_transfer_id_fkey" FOREIGN KEY ("tenant_id", "transfer_id") REFERENCES "shipment_transfers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_transfer_items" ADD CONSTRAINT "shipment_transfer_items_tenant_id_package_id_fkey" FOREIGN KEY ("tenant_id", "package_id") REFERENCES "shipment_packages"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_incidents" ADD CONSTRAINT "shipment_incidents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_incidents" ADD CONSTRAINT "shipment_incidents_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_incidents" ADD CONSTRAINT "shipment_incidents_tenant_id_package_id_fkey" FOREIGN KEY ("tenant_id", "package_id") REFERENCES "shipment_packages"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_incidents" ADD CONSTRAINT "shipment_incidents_tenant_id_transfer_id_fkey" FOREIGN KEY ("tenant_id", "transfer_id") REFERENCES "shipment_transfers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ============================================================================
-- Reglas de cada fila
-- ============================================================================
ALTER TABLE "warehouses"
  ADD CONSTRAINT "warehouses_code" CHECK ("code" ~ '^[A-Z0-9][A-Z0-9-]{0,15}$' AND ("kind" = 'AGENCY') = ("code" LIKE 'ALM-%')),
  ADD CONSTRAINT "warehouses_name" CHECK (char_length(btrim("name")) BETWEEN 2 AND 100),
  ADD CONSTRAINT "warehouses_place" CHECK (
    num_nonnulls("branch_id", "location_id") = 1 AND ("kind" <> 'AGENCY' OR "branch_id" IS NOT NULL));
CREATE UNIQUE INDEX "warehouses_one_per_branch" ON "warehouses"("tenant_id", "branch_id") WHERE "kind" = 'AGENCY';

ALTER TABLE "shipment_transfers"
  ADD CONSTRAINT "shipment_transfers_code" CHECK ("code" ~ '^[2-9A-HJ-NP-Z]{8}$'),
  ADD CONSTRAINT "shipment_transfers_warehouses" CHECK ("origin_warehouse_id" <> "destination_warehouse_id"),
  ADD CONSTRAINT "shipment_transfers_way" CHECK (
    num_nonnulls("trip_id", "from_seq", "to_seq", "zone_code") IN (0, 4)
    AND ("trip_id" IS NULL) = ("carrier" IS NOT NULL)
    AND ("trip_id" IS NULL OR ("from_seq" >= 0 AND "to_seq" > "from_seq"))),
  ADD CONSTRAINT "shipment_transfers_texts" CHECK (
    ("carrier" IS NULL OR char_length(btrim("carrier")) BETWEEN 2 AND 200)
    AND ("observations" IS NULL OR char_length(btrim("observations")) BETWEEN 2 AND 500)
    AND ("status" = 'CANCELLED') = ("cancel_reason" IS NOT NULL)
    AND ("cancel_reason" IS NULL OR char_length(btrim("cancel_reason")) BETWEEN 3 AND 300)),
  ADD CONSTRAINT "shipment_transfers_times" CHECK (
    num_nonnulls("dispatched_at", "dispatched_by_kind", "dispatched_by_id") IN (0, 3)
    AND num_nonnulls("closed_at", "closed_by_kind", "closed_by_id") IN (0, 3)
    AND ("status" IN ('IN_TRANSIT', 'RECEIVED', 'PARTIALLY_RECEIVED', 'INCIDENT')) = ("dispatched_at" IS NOT NULL)
    AND ("status" IN ('RECEIVED', 'PARTIALLY_RECEIVED', 'INCIDENT', 'CANCELLED')) = ("closed_at" IS NOT NULL));

ALTER TABLE "shipment_transfer_items"
  ADD CONSTRAINT "transfer_items_open" CHECK (("status" IN ('PENDING', 'MISSING')) = ("closed_at" IS NULL)),
  ADD CONSTRAINT "transfer_items_received" CHECK (
    ("status" IN ('RECEIVED', 'DAMAGED', 'EXTRA')) = ("received_at" IS NOT NULL)),
  ADD CONSTRAINT "transfer_items_damaged" CHECK (
    ("status" <> 'DAMAGED' OR "damaged") AND (NOT "damaged" OR "status" IN ('DAMAGED', 'EXTRA'))),
  ADD CONSTRAINT "transfer_items_notes" CHECK ("notes" IS NULL OR char_length(btrim("notes")) BETWEEN 2 AND 300);
CREATE UNIQUE INDEX "transfer_items_one_open" ON "shipment_transfer_items"("tenant_id", "package_id")
  WHERE "closed_at" IS NULL;

ALTER TABLE "shipment_incidents"
  ADD CONSTRAINT "shipment_incidents_notes" CHECK (
    ("notes" IS NULL OR char_length(btrim("notes")) BETWEEN 2 AND 300)
    AND ("kind" NOT IN ('DAMAGED', 'LOST') OR "notes" IS NOT NULL));

-- ============================================================================
-- Lo ya registrado: un almacén por sucursal, y los bultos recibidos en el de su sucursal de origen
-- ============================================================================
DROP TRIGGER shipments_fixed ON "shipments";
DROP TRIGGER shipment_packages_fixed ON "shipment_packages";
DO $$
DECLARE t uuid;
BEGIN
  FOR t IN SELECT id FROM "tenants" LOOP
    PERFORM set_config('app.tenant_id', t::text, true);
    INSERT INTO "warehouses" ("id", "tenant_id", "code", "name", "kind", "branch_id", "archived_at")
      SELECT gen_random_uuid(), b.tenant_id, 'ALM-' || b.code, 'Almacén ' || b.name, 'AGENCY', b.id, b.archived_at
        FROM "branches" b;
    UPDATE "shipment_packages" p SET "current_warehouse_id" = w.id
      FROM "shipments" s JOIN "warehouses" w ON w.tenant_id = s.tenant_id AND w.branch_id = s.origin_branch_id AND w.kind = 'AGENCY'
     WHERE s.tenant_id = p.tenant_id AND s.id = p.shipment_id;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
ALTER TABLE "shipment_packages"
  ADD CONSTRAINT "shipment_packages_place" CHECK (("status" = 'STORED') = ("current_warehouse_id" IS NOT NULL));

-- ============================================================================
-- El envío: solo cambia su estado, y lo dicen sus bultos
-- ============================================================================
CREATE FUNCTION shipments_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  n int; bad int; moving int; arrived int; home int;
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
  SELECT count(*), count(*) FILTER (WHERE p.status IN ('MISSING', 'LOST')),
         count(*) FILTER (WHERE p.status = 'IN_TRANSIT'),
         count(*) FILTER (WHERE w.branch_id = NEW.destination_branch_id),
         count(*) FILTER (WHERE w.branch_id = NEW.origin_branch_id)
    INTO n, bad, moving, arrived, home
    FROM shipment_packages p LEFT JOIN warehouses w ON w.tenant_id = p.tenant_id AND w.id = p.current_warehouse_id
   WHERE p.tenant_id = NEW.tenant_id AND p.shipment_id = NEW.id;
  NEW.status := CASE
    WHEN bad > 0 THEN 'INCIDENT'
    WHEN moving > 0 THEN 'IN_TRANSIT'
    WHEN arrived = n THEN 'READY_FOR_PICKUP'
    WHEN arrived > 0 THEN 'ARRIVED'
    WHEN home = n THEN 'RECEIVED'
    ELSE 'IN_WAREHOUSE'
  END::shipment_status;
  RETURN NEW;
END $$;
CREATE TRIGGER shipments_status BEFORE UPDATE OR DELETE ON "shipments"
  FOR EACH ROW EXECUTE FUNCTION shipments_status();

-- El bulto: cambia dónde está; sus medidas se anotan una vez si faltaban. Lo demás es fijo.
CREATE FUNCTION shipment_packages_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' OR (to_jsonb(NEW) - 'status' - 'current_warehouse_id' - 'length_cm' - 'width_cm' - 'height_cm')
      <> (to_jsonb(OLD) - 'status' - 'current_warehouse_id' - 'length_cm' - 'width_cm' - 'height_cm')
     OR (OLD.length_cm IS NOT NULL AND (NEW.length_cm, NEW.width_cm, NEW.height_cm)
          IS DISTINCT FROM (OLD.length_cm, OLD.width_cm, OLD.height_cm)) THEN
    RAISE EXCEPTION 'Lo registrado al recibir una encomienda no cambia ni se borra (shipment_packages)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipment_packages_guard BEFORE UPDATE OR DELETE ON "shipment_packages"
  FOR EACH ROW EXECUTE FUNCTION shipment_packages_guard();

CREATE FUNCTION shipment_packages_shipment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE shipments SET status = status WHERE tenant_id = NEW.tenant_id AND id = NEW.shipment_id;
  RETURN NULL;
END $$;
CREATE TRIGGER shipment_packages_shipment AFTER UPDATE OF "status", "current_warehouse_id" ON "shipment_packages"
  FOR EACH ROW EXECUTE FUNCTION shipment_packages_shipment();

-- ============================================================================
-- El traslado y sus bultos
-- ============================================================================
CREATE FUNCTION shipment_transfers_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un traslado no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'Un traslado nace en borrador' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status <> OLD.status AND (OLD.status, NEW.status) NOT IN (
       ('DRAFT', 'READY'), ('DRAFT', 'CANCELLED'), ('READY', 'DRAFT'), ('READY', 'IN_TRANSIT'), ('READY', 'CANCELLED'),
       ('IN_TRANSIT', 'READY'), ('IN_TRANSIT', 'RECEIVED'), ('IN_TRANSIT', 'PARTIALLY_RECEIVED'),
       ('PARTIALLY_RECEIVED', 'RECEIVED'), ('PARTIALLY_RECEIVED', 'INCIDENT'), ('INCIDENT', 'RECEIVED')) THEN
    RAISE EXCEPTION 'Transición de traslado no permitida: % → %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_transfers_transition';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.code, NEW.created_by_kind, NEW.created_by_id, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.code, OLD.created_by_kind, OLD.created_by_id, OLD.created_at)
     OR (NOT (OLD.status = 'DRAFT' AND NEW.status = 'DRAFT') AND
         (NEW.origin_warehouse_id, NEW.destination_warehouse_id, NEW.trip_id, NEW.from_seq, NEW.to_seq, NEW.zone_code,
          NEW.carrier, NEW.observations)
         IS DISTINCT FROM
         (OLD.origin_warehouse_id, OLD.destination_warehouse_id, OLD.trip_id, OLD.from_seq, OLD.to_seq, OLD.zone_code,
          OLD.carrier, OLD.observations)) THEN
    RAISE EXCEPTION 'Un traslado solo cambia sus datos en borrador' USING ERRCODE = 'check_violation';
  END IF;
  -- En un viaje sale con su parada (y vuelve a listo si esa salida se revierte).
  IF NEW.trip_id IS NOT NULL AND NEW.status <> OLD.status AND 'IN_TRANSIT' IN (OLD.status::text, NEW.status::text)
     AND (NEW.status = 'READY') <> EXISTS (
       SELECT 1 FROM trip_stops s WHERE s.tenant_id = NEW.tenant_id AND s.trip_id = NEW.trip_id AND s.seq = NEW.from_seq
          AND s.actual_departure_at IS NULL) THEN
    RAISE EXCEPTION 'Un traslado en un viaje sale con su parada'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_transfers_departure';
  END IF;
  IF OLD.status = 'IN_TRANSIT' AND NEW.status = 'READY' AND (NEW.trip_id IS NULL OR EXISTS (
       SELECT 1 FROM shipment_transfer_items i
        WHERE i.tenant_id = NEW.tenant_id AND i.transfer_id = NEW.id AND i.status <> 'PENDING')) THEN
    RAISE EXCEPTION 'Un traslado con bultos recibidos no vuelve atrás'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_transfers_revert';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipment_transfers_guard BEFORE INSERT OR UPDATE OR DELETE ON "shipment_transfers"
  FOR EACH ROW EXECUTE FUNCTION shipment_transfers_guard();

CREATE FUNCTION shipment_transfer_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st transfer_status;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.id, NEW.tenant_id, NEW.transfer_id, NEW.package_id, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.transfer_id, OLD.package_id, OLD.created_at)
       OR (OLD.status, NEW.status) NOT IN (
         ('PENDING', 'RECEIVED'), ('PENDING', 'DAMAGED'), ('PENDING', 'MISSING'), ('PENDING', 'CANCELLED'),
         ('MISSING', 'RECEIVED'), ('MISSING', 'DAMAGED'), ('MISSING', 'LOST'), ('MISSING', 'FOUND'),
         ('LOST', 'RECEIVED'), ('LOST', 'DAMAGED')) THEN
      RAISE EXCEPTION 'Transición de bulto no permitida: % → %', OLD.status, NEW.status
        USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_items_transition';
    END IF;
    RETURN NEW;
  END IF;
  SELECT status INTO st FROM shipment_transfers
   WHERE tenant_id = coalesce(NEW.tenant_id, OLD.tenant_id) AND id = coalesce(NEW.transfer_id, OLD.transfer_id) FOR SHARE;
  IF TG_OP = 'DELETE' THEN
    IF st IS DISTINCT FROM 'DRAFT' THEN
      RAISE EXCEPTION 'La carga solo cambia en borrador' USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_items_draft';
    END IF;
    RETURN OLD;
  END IF;
  IF NOT ((NEW.status = 'PENDING' AND st = 'DRAFT')
       OR (NEW.status = 'EXTRA' AND st IN ('IN_TRANSIT', 'PARTIALLY_RECEIVED'))) THEN
    RAISE EXCEPTION 'La carga solo cambia en borrador' USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_items_draft';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER shipment_transfer_items_guard BEFORE INSERT OR UPDATE OR DELETE ON "shipment_transfer_items"
  FOR EACH ROW EXECUTE FUNCTION shipment_transfer_items_guard();

CREATE FUNCTION shipment_incidents_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Una incidencia solo se agrega' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER shipment_incidents_guard BEFORE UPDATE OR DELETE ON "shipment_incidents"
  FOR EACH ROW EXECUTE FUNCTION shipment_incidents_guard();

-- Al cerrar: el bulto está donde dicen sus traslados.
CREATE FUNCTION package_consistency_check() RETURNS trigger LANGUAGE plpgsql AS $$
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
    ELSIF p.status = 'LOST' THEN RETURN NULL;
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
CREATE CONSTRAINT TRIGGER shipment_packages_consistent AFTER INSERT OR UPDATE OF "status", "current_warehouse_id" ON "shipment_packages"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION package_consistency_check();
CREATE CONSTRAINT TRIGGER transfer_items_consistent AFTER INSERT OR UPDATE OR DELETE ON "shipment_transfer_items"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION package_consistency_check();

-- Al cerrar: el estado del traslado cuadra con sus bultos y con la bodega.
CREATE FUNCTION transfer_consistency_check() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  t shipment_transfers%ROWTYPE;
  n int; pending int; missing int; lost int; cancelled int; wrong int; ok boolean;
BEGIN
  SELECT * INTO t FROM shipment_transfers WHERE tenant_id = NEW.tenant_id AND id = NEW.id;
  SELECT count(*), count(*) FILTER (WHERE i.status = 'PENDING'), count(*) FILTER (WHERE i.status = 'MISSING'),
         count(*) FILTER (WHERE i.status = 'LOST'), count(*) FILTER (WHERE i.status = 'CANCELLED'),
         count(*) FILTER (WHERE i.status = 'PENDING' AND (
           (t.status IN ('DRAFT', 'READY')
             AND (p.status <> 'STORED' OR p.current_warehouse_id IS DISTINCT FROM t.origin_warehouse_id))
           OR (t.status = 'IN_TRANSIT' AND p.status <> 'IN_TRANSIT')))
    INTO n, pending, missing, lost, cancelled, wrong
    FROM shipment_transfer_items i JOIN shipment_packages p ON p.tenant_id = i.tenant_id AND p.id = i.package_id
   WHERE i.tenant_id = t.tenant_id AND i.transfer_id = t.id;
  ok := wrong = 0 AND CASE t.status
    WHEN 'DRAFT' THEN pending = n
    WHEN 'READY' THEN pending = n AND n > 0
    WHEN 'IN_TRANSIT' THEN missing = 0 AND lost = 0 AND cancelled = 0 AND n > 0
    WHEN 'PARTIALLY_RECEIVED' THEN pending = 0 AND missing > 0
    WHEN 'RECEIVED' THEN pending = 0 AND missing = 0 AND lost = 0
    WHEN 'INCIDENT' THEN pending = 0 AND missing = 0 AND lost > 0
    ELSE cancelled = n
  END;
  IF NOT ok THEN
    RAISE EXCEPTION 'El estado del traslado no cuadra con sus bultos (%)', t.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_transfers_consistent';
  END IF;
  IF (t.trip_id IS NOT NULL AND t.status NOT IN ('DRAFT', 'CANCELLED')) <> EXISTS (
       SELECT 1 FROM pool_allocations a JOIN trip_capacity_pools c ON c.tenant_id = a.tenant_id AND c.id = a.pool_id
        WHERE a.tenant_id = t.tenant_id AND a.holder_type = 'TRANSFER' AND a.holder_id = t.id AND a.status = 'CONFIRMED'
          AND c.trip_id = t.trip_id) THEN
    RAISE EXCEPTION 'Un traslado listo o en camino en un viaje ocupa su bodega, y solo entonces'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_transfers_hold';
  END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER shipment_transfers_consistent AFTER INSERT OR UPDATE ON "shipment_transfers"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION transfer_consistency_check();

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "warehouses" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "warehouses" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "warehouses"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "shipment_transfers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipment_transfers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipment_transfers"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "shipment_transfer_items" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipment_transfer_items" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipment_transfer_items"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "shipment_incidents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipment_incidents" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipment_incidents"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034)
-- ============================================================================
GRANT SELECT, INSERT ON "warehouses", "shipment_transfers", "shipment_incidents" TO yebo_app;
GRANT SELECT, INSERT, DELETE ON "shipment_transfer_items" TO yebo_app;
GRANT UPDATE ("name", "archived_at", "updated_at") ON "warehouses" TO yebo_app;
GRANT UPDATE ("status") ON "shipments" TO yebo_app;
GRANT UPDATE ("status", "current_warehouse_id", "length_cm", "width_cm", "height_cm") ON "shipment_packages" TO yebo_app;
GRANT UPDATE ("origin_warehouse_id", "destination_warehouse_id", "status", "trip_id", "from_seq", "to_seq", "zone_code",
              "carrier", "observations", "dispatched_at", "dispatched_by_kind", "dispatched_by_id", "closed_at",
              "closed_by_kind", "closed_by_id", "cancel_reason") ON "shipment_transfers" TO yebo_app;
GRANT UPDATE ("status", "damaged", "notes", "received_at", "closed_at") ON "shipment_transfer_items" TO yebo_app;

-- ============================================================================
-- Permisos (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'warehouses.manage', 'PARCELS', 'Agregar, renombrar y archivar almacenes', false, now()),
  (gen_random_uuid(), 'transfers.manage', 'PARCELS', 'Cargar, cerrar, despachar y anular traslados de bultos', false, now()),
  (gen_random_uuid(), 'transfers.receive', 'PARCELS', 'Recibir traslados y registrar lo dañado, lo faltante y lo de más', false, now()),
  (gen_random_uuid(), 'transfers.incidents', 'PARCELS', 'Confirmar la pérdida de un bulto que faltó en un traslado', true, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET
  "permission_codes" = "permission_codes"
    || ARRAY(SELECT c FROM unnest(ARRAY['warehouses.manage', 'transfers.manage', 'transfers.receive', 'transfers.incidents']) c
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
       WHERE p.code IN ('warehouses.manage', 'transfers.manage', 'transfers.receive', 'transfers.incidents')
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
