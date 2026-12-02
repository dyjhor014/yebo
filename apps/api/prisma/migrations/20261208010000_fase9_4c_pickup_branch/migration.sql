-- Fase 9.4c · Cambiar la sucursal de recojo (plan de la Fase 9: P77 y P87).
--   shipment_pickup_changes: el cambio, con su motivo, quién y cuándo. Solo se agrega; al insertarlo, la base cambia
--   shipments.destination_branch_id y vuelve a calcular el estado (lista para recoger si los bultos ya están allí).
--   A otra sucursal activa, punto de recojo y con agencia, del mismo distrito (ubigeo) o de la misma ubicación; no a la de
--   origen. Antes de entregar: ni entregada (ni en parte), ni devuelta, ni anulada. El precio, la clave y las autorizaciones
--   no cambian.
--   Permiso shipments.pickup.change (plantilla Administrador).
--
-- Reversión (como yebo_owner; comprobada en una transacción revertida con datos; se pierden los cambios):
--   -- Antes, tenant a tenant (RLS forzado): cada envío vuelve a la sucursal de su primer cambio y se recalcula su estado:
--   ALTER TABLE "shipments" DISABLE TRIGGER shipments_status;
--   UPDATE "shipments" s SET "destination_branch_id" = c.from_branch_id FROM "shipment_pickup_changes" c
--    WHERE c.tenant_id = s.tenant_id AND c.shipment_id = s.id AND c.seq = 1;
--   ALTER TABLE "shipments" ENABLE TRIGGER shipments_status;
--   UPDATE "shipments" s SET "status" = s.status
--    WHERE EXISTS (SELECT 1 FROM "shipment_pickup_changes" c WHERE c.tenant_id = s.tenant_id AND c.shipment_id = s.id);
--   DROP TABLE "shipment_pickup_changes";
--   DROP FUNCTION shipment_pickup_changes_guard(), shipment_pickup_changes_apply();
--   REVOKE UPDATE ("destination_branch_id") ON "shipments" FROM yebo_app;
--   -- shipments_status(): volver a la de la 20261205010000_fase9_4b_exceptions.
--   -- Permiso: quitarlo de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261208010000_fase9_4c_pickup_branch';

-- CreateTable
CREATE TABLE "shipment_pickup_changes" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "shipment_id" UUID NOT NULL,
    "seq" SMALLINT NOT NULL DEFAULT 0,
    "from_branch_id" UUID NOT NULL,
    "to_branch_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "changed_by_kind" "membership_change_actor" NOT NULL,
    "changed_by_id" UUID NOT NULL,
    "changed_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "shipment_pickup_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "shipment_pickup_changes_tenant_id_to_branch_id_idx" ON "shipment_pickup_changes"("tenant_id", "to_branch_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_pickup_changes_tenant_id_id_key" ON "shipment_pickup_changes"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_pickup_changes_tenant_id_shipment_id_seq_key" ON "shipment_pickup_changes"("tenant_id", "shipment_id", "seq");

-- AddForeignKey
ALTER TABLE "shipment_pickup_changes" ADD CONSTRAINT "shipment_pickup_changes_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_pickup_changes" ADD CONSTRAINT "shipment_pickup_changes_tenant_id_shipment_id_fkey" FOREIGN KEY ("tenant_id", "shipment_id") REFERENCES "shipments"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_pickup_changes" ADD CONSTRAINT "shipment_pickup_changes_tenant_id_from_branch_id_fkey" FOREIGN KEY ("tenant_id", "from_branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "shipment_pickup_changes" ADD CONSTRAINT "shipment_pickup_changes_tenant_id_to_branch_id_fkey" FOREIGN KEY ("tenant_id", "to_branch_id") REFERENCES "branches"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

ALTER TABLE "shipment_pickup_changes"
  ADD CONSTRAINT "shipment_pickup_changes_reason" CHECK (char_length(btrim("reason")) BETWEEN 3 AND 300),
  ADD CONSTRAINT "shipment_pickup_changes_other" CHECK ("from_branch_id" <> "to_branch_id");

-- ============================================================================
-- El cambio: solo se agrega, se revisa contra el envío bloqueado y cambia su destino
-- ============================================================================
CREATE TRIGGER shipment_pickup_changes_fixed BEFORE UPDATE OR DELETE ON "shipment_pickup_changes"
  FOR EACH ROW EXECUTE FUNCTION delivery_records_fixed();

CREATE FUNCTION shipment_pickup_changes_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record; f record; t record;
BEGIN
  SELECT origin_branch_id, destination_branch_id, status INTO s FROM shipments
   WHERE tenant_id = NEW.tenant_id AND id = NEW.shipment_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NEW; END IF; -- la llave foránea lo rechaza
  IF NEW.from_branch_id IS DISTINCT FROM s.destination_branch_id THEN
    RAISE EXCEPTION 'La encomienda ya no se recoge en esa sucursal'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_pickup_changes_current';
  END IF;
  IF s.status IN ('DELIVERED', 'RETURNED', 'CANCELLED') OR EXISTS (
       SELECT 1 FROM shipment_packages p
        WHERE p.tenant_id = NEW.tenant_id AND p.shipment_id = NEW.shipment_id
          AND p.status IN ('DELIVERED', 'RETURNED', 'CANCELLED')) THEN
    RAISE EXCEPTION 'Una encomienda entregada, devuelta o anulada no cambia de sucursal'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_pickup_changes_open';
  END IF;
  SELECT b.location_id, l.ubigeo INTO f FROM branches b JOIN locations l ON l.tenant_id = b.tenant_id AND l.id = b.location_id
   WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.from_branch_id;
  SELECT b.location_id, l.ubigeo, b.is_pickup_point, b.archived_at INTO t
    FROM branches b JOIN locations l ON l.tenant_id = b.tenant_id AND l.id = b.location_id
   WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.to_branch_id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF t.archived_at IS NOT NULL OR NOT t.is_pickup_point OR NEW.to_branch_id = s.origin_branch_id OR NOT EXISTS (
       SELECT 1 FROM warehouses w
        WHERE w.tenant_id = NEW.tenant_id AND w.branch_id = NEW.to_branch_id AND w.kind = 'AGENCY' AND w.archived_at IS NULL) THEN
    RAISE EXCEPTION 'En esa sucursal no se recogen encomiendas'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_pickup_changes_branch';
  END IF;
  -- Sin ubigeo en alguna de las dos, solo la misma ubicación (coalesce: NULL no deja pasar).
  IF NOT coalesce(f.location_id = t.location_id OR f.ubigeo = t.ubigeo, false) THEN
    RAISE EXCEPTION 'Solo a otra sucursal del mismo distrito'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'shipment_pickup_changes_place';
  END IF;
  SELECT coalesce(max(c.seq), 0) + 1 INTO NEW.seq FROM shipment_pickup_changes c
   WHERE c.tenant_id = NEW.tenant_id AND c.shipment_id = NEW.shipment_id;
  RETURN NEW;
END $$;
CREATE TRIGGER shipment_pickup_changes_guard BEFORE INSERT ON "shipment_pickup_changes"
  FOR EACH ROW EXECUTE FUNCTION shipment_pickup_changes_guard();

CREATE FUNCTION shipment_pickup_changes_apply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE shipments SET destination_branch_id = NEW.to_branch_id
   WHERE tenant_id = NEW.tenant_id AND id = NEW.shipment_id;
  RETURN NULL;
END $$;
CREATE TRIGGER shipment_pickup_changes_apply AFTER INSERT ON "shipment_pickup_changes"
  FOR EACH ROW EXECUTE FUNCTION shipment_pickup_changes_apply();

-- ============================================================================
-- Estados (9.3, 9.4a y 9.4b): el destino cambia solo con su registro
-- ============================================================================
CREATE OR REPLACE FUNCTION shipments_status() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  n int; missing int; lost int; moving int; arrived int; home int; out int; back int; void int;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Lo registrado al recibir una encomienda no cambia ni se borra (shipments)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (to_jsonb(NEW) - 'status' - 'destination_branch_id') <> (to_jsonb(OLD) - 'status' - 'destination_branch_id') THEN
    RAISE EXCEPTION 'Lo registrado al recibir una encomienda no cambia ni se borra (shipments)'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- 9.4c: el destino cambia solo con el último cambio registrado, y una sola vez.
  IF NEW.destination_branch_id IS DISTINCT FROM OLD.destination_branch_id AND NOT EXISTS (
       SELECT 1 FROM shipment_pickup_changes c
        WHERE c.tenant_id = NEW.tenant_id AND c.shipment_id = NEW.id
          AND c.from_branch_id = OLD.destination_branch_id AND c.to_branch_id = NEW.destination_branch_id
          AND c.seq = (SELECT max(m.seq) FROM shipment_pickup_changes m
                        WHERE m.tenant_id = NEW.tenant_id AND m.shipment_id = NEW.id)) THEN
    RAISE EXCEPTION 'La sucursal de recojo solo cambia con su registro (shipment_pickup_changes)'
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

-- ============================================================================
-- RLS y privilegios (ADR-034)
-- ============================================================================
ALTER TABLE "shipment_pickup_changes" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "shipment_pickup_changes" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "shipment_pickup_changes"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
GRANT SELECT, INSERT ON "shipment_pickup_changes" TO yebo_app;
GRANT UPDATE ("destination_branch_id") ON "shipments" TO yebo_app;

-- ============================================================================
-- Permiso de la 9.4c (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'shipments.pickup.change', 'PARCELS',
   'Cambiar la sucursal de recojo de una encomienda a otra del mismo distrito', true, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET
  "permission_codes" = "permission_codes"
    || ARRAY(SELECT c FROM unnest(ARRAY['shipments.pickup.change']) c WHERE NOT (c = ANY ("permission_codes"))),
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
       WHERE p.code = 'shipments.pickup.change'
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
