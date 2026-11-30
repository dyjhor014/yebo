-- Fase 9.1 · Tarifario de encomiendas (data-dictionary §9; plan de la Fase 9, F9-Q1 a F9-Q3 y F9-Q15; ADR-010).
--   goods_categories: categorías de mercancía de la empresa; accepted = false: no se recibe.
--   rate_tables / rate_table_versions / rate_rules: la empresa elige por tarifario cómo cobra (peso, volumen, el mayor,
--   la suma, por bulto o fijo). Un borrador por tarifario; publicada, una versión y sus reglas no cambian (triggers):
--   solo se anula. Cada regla lleva exactamente los precios de su forma de cobro; los rangos de una misma clave (par y
--   categoría) no se cruzan (EXCLUDE). Cuál vale en una fecha lo decide la API: la publicada de inicio más reciente y, a
--   igual inicio, la de número mayor.
--   Todas de tenant, con RLS forzado. Permiso rates.manage (plantilla Administrador). service: solo PARCEL por ahora
--   (la carga, en la Fase 10).
--
-- Reversión (como yebo_owner; se pierden los tarifarios y las categorías):
--   DROP TABLE "rate_rules", "rate_table_versions", "rate_tables", "goods_categories";
--   DROP FUNCTION "rate_rules_guard"(); DROP FUNCTION "rate_versions_guard"();
--   DROP TYPE "charge_basis"; DROP TYPE "rate_version_status";
--   -- Permiso rates.manage: quitarlo de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261201010000_fase9_1_rates';

-- CreateEnum
CREATE TYPE "charge_basis" AS ENUM ('WEIGHT', 'VOLUME', 'GREATER_OF', 'SUM', 'PER_PACKAGE', 'FIXED');

-- CreateEnum
CREATE TYPE "rate_version_status" AS ENUM ('DRAFT', 'PUBLISHED', 'CANCELLED');

-- CreateTable
CREATE TABLE "goods_categories" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "accepted" BOOLEAN NOT NULL,
    "archived_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "goods_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_tables" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "service" "transport_service" NOT NULL DEFAULT 'PARCEL',
    "archived_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rate_tables_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_table_versions" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "rate_table_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "status" "rate_version_status" NOT NULL DEFAULT 'DRAFT',
    "currency" TEXT NOT NULL DEFAULT 'PEN',
    "charge_basis" "charge_basis" NOT NULL,
    "volumetric_factor" INTEGER,
    "weight_step" DECIMAL(6,3) NOT NULL,
    "volume_step" DECIMAL(8,6) NOT NULL,
    "amount_step" DECIMAL(4,2) NOT NULL,
    "min_charge" DECIMAL(7,2),
    "valid_from" DATE,
    "published_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rate_table_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rate_rules" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "version_id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "origin_location_id" UUID,
    "destination_location_id" UUID,
    "goods_category_id" UUID,
    "range_from" DECIMAL(12,6) NOT NULL,
    "range_to" DECIMAL(12,6),
    "price_per_kg" DECIMAL(7,2),
    "price_per_m3" DECIMAL(7,2),
    "price_per_package" DECIMAL(7,2),
    "fixed_price" DECIMAL(7,2),
    "min_charge" DECIMAL(7,2),

    CONSTRAINT "rate_rules_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "goods_categories_tenant_id_id_key" ON "goods_categories"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "goods_categories_tenant_id_code_key" ON "goods_categories"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "rate_tables_tenant_id_id_key" ON "rate_tables"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "rate_tables_tenant_id_name_key" ON "rate_tables"("tenant_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "rate_table_versions_tenant_id_id_key" ON "rate_table_versions"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "rate_table_versions_tenant_id_rate_table_id_version_key" ON "rate_table_versions"("tenant_id", "rate_table_id", "version");

-- CreateIndex
CREATE INDEX "rate_rules_tenant_id_origin_location_id_idx" ON "rate_rules"("tenant_id", "origin_location_id");

-- CreateIndex
CREATE INDEX "rate_rules_tenant_id_destination_location_id_idx" ON "rate_rules"("tenant_id", "destination_location_id");

-- CreateIndex
CREATE INDEX "rate_rules_tenant_id_goods_category_id_idx" ON "rate_rules"("tenant_id", "goods_category_id");

-- CreateIndex
CREATE UNIQUE INDEX "rate_rules_tenant_id_version_id_seq_key" ON "rate_rules"("tenant_id", "version_id", "seq");

-- AddForeignKey
ALTER TABLE "goods_categories" ADD CONSTRAINT "goods_categories_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "rate_tables" ADD CONSTRAINT "rate_tables_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "rate_table_versions" ADD CONSTRAINT "rate_table_versions_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "rate_table_versions" ADD CONSTRAINT "rate_table_versions_tenant_id_rate_table_id_fkey" FOREIGN KEY ("tenant_id", "rate_table_id") REFERENCES "rate_tables"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "rate_rules" ADD CONSTRAINT "rate_rules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "rate_rules" ADD CONSTRAINT "rate_rules_tenant_id_version_id_fkey" FOREIGN KEY ("tenant_id", "version_id") REFERENCES "rate_table_versions"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "rate_rules" ADD CONSTRAINT "rate_rules_tenant_id_origin_location_id_fkey" FOREIGN KEY ("tenant_id", "origin_location_id") REFERENCES "locations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "rate_rules" ADD CONSTRAINT "rate_rules_tenant_id_destination_location_id_fkey" FOREIGN KEY ("tenant_id", "destination_location_id") REFERENCES "locations"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "rate_rules" ADD CONSTRAINT "rate_rules_tenant_id_goods_category_id_fkey" FOREIGN KEY ("tenant_id", "goods_category_id") REFERENCES "goods_categories"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- ============================================================================
-- Reglas de cada fila
-- ============================================================================
ALTER TABLE "goods_categories"
  ADD CONSTRAINT "goods_categories_code" CHECK ("code" ~ '^[A-Z][A-Z0-9_]{1,23}$'),
  ADD CONSTRAINT "goods_categories_name" CHECK (length(btrim("name")) BETWEEN 2 AND 80);

ALTER TABLE "rate_tables"
  ADD CONSTRAINT "rate_tables_name" CHECK (length(btrim("name")) BETWEEN 2 AND 80),
  ADD CONSTRAINT "rate_tables_service" CHECK ("service" = 'PARCEL');

ALTER TABLE "rate_table_versions"
  ADD CONSTRAINT "rate_versions_number" CHECK ("version" >= 1 AND "revision" >= 1),
  ADD CONSTRAINT "rate_versions_currency" CHECK ("currency" = 'PEN'),
  -- El factor volumétrico lo escribe la empresa, solo y siempre al cobrar el mayor (F9-Q2).
  ADD CONSTRAINT "rate_versions_factor" CHECK (
    ("charge_basis" = 'GREATER_OF') = ("volumetric_factor" IS NOT NULL)
    AND ("volumetric_factor" IS NULL OR "volumetric_factor" BETWEEN 100 AND 100000)),
  ADD CONSTRAINT "rate_versions_steps" CHECK (
    "weight_step" IN (0.001, 0.1, 0.5, 1) AND "volume_step" IN (0.000001, 0.001, 0.01, 0.1)
    AND "amount_step" IN (0.01, 0.1, 0.5, 1)),
  ADD CONSTRAINT "rate_versions_min" CHECK ("min_charge" IS NULL OR "min_charge" > 0),
  ADD CONSTRAINT "rate_versions_status" CHECK (
    CASE "status"
      WHEN 'DRAFT' THEN "valid_from" IS NULL AND "published_at" IS NULL AND "cancelled_at" IS NULL
      WHEN 'PUBLISHED' THEN "valid_from" IS NOT NULL AND "published_at" IS NOT NULL AND "cancelled_at" IS NULL
      ELSE "cancelled_at" IS NOT NULL AND ("valid_from" IS NULL) = ("published_at" IS NULL)
    END);
-- Un borrador por tarifario.
CREATE UNIQUE INDEX "rate_versions_one_draft" ON "rate_table_versions"("tenant_id", "rate_table_id")
  WHERE "status" = 'DRAFT';

ALTER TABLE "rate_rules"
  ADD CONSTRAINT "rate_rules_seq" CHECK ("seq" >= 0),
  ADD CONSTRAINT "rate_rules_pair" CHECK (
    ("origin_location_id" IS NULL) = ("destination_location_id" IS NULL)
    AND ("origin_location_id" IS NULL OR "origin_location_id" <> "destination_location_id")),
  ADD CONSTRAINT "rate_rules_range" CHECK ("range_from" >= 0 AND ("range_to" IS NULL OR "range_to" > "range_from")),
  ADD CONSTRAINT "rate_rules_prices" CHECK (
    ("price_per_kg" IS NULL OR "price_per_kg" > 0) AND ("price_per_m3" IS NULL OR "price_per_m3" > 0)
    AND ("price_per_package" IS NULL OR "price_per_package" > 0) AND ("fixed_price" IS NULL OR "fixed_price" > 0)
    AND ("min_charge" IS NULL OR "min_charge" > 0)),
  -- Un rango, una regla: los de la misma clave (par y categoría; nulo = todos) no se cruzan.
  ADD CONSTRAINT "rate_rules_no_overlap" EXCLUDE USING gist (
    "version_id" WITH =,
    (coalesce("origin_location_id", '00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
    (coalesce("destination_location_id", '00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
    (coalesce("goods_category_id", '00000000-0000-0000-0000-000000000000'::uuid)) WITH =,
    numrange("range_from", "range_to", '[)') WITH &&);

-- Las reglas solo cambian con su versión en borrador (se bloquea: no se publica a la vez).
CREATE FUNCTION "rate_rules_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE s rate_version_status;
BEGIN
  SELECT status INTO s FROM rate_table_versions
   WHERE id = coalesce(NEW.version_id, OLD.version_id) FOR SHARE;
  IF s IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'rate_rules: las reglas de una versión publicada no cambian' USING ERRCODE = 'P0001';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.version_id <> OLD.version_id THEN
    RAISE EXCEPTION 'rate_rules: una regla no cambia de versión' USING ERRCODE = 'P0001';
  END IF;
  RETURN coalesce(NEW, OLD);
END $$;
CREATE TRIGGER "rate_rules_guard" BEFORE INSERT OR UPDATE OR DELETE ON "rate_rules"
  FOR EACH ROW EXECUTE FUNCTION "rate_rules_guard"();

-- Nace en borrador; se publica con sus reglas completas; publicada, solo se anula; anulada es definitivo.
CREATE FUNCTION "rate_versions_guard"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'DRAFT' THEN
      RAISE EXCEPTION 'rate_table_versions: una versión nace en borrador' USING ERRCODE = 'P0001';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'CANCELLED' THEN
    RAISE EXCEPTION 'rate_table_versions: una versión anulada no cambia' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'PUBLISHED' AND (NEW.status <> 'CANCELLED'
     OR (to_jsonb(NEW) - 'status' - 'cancelled_at' - 'updated_at')
        <> (to_jsonb(OLD) - 'status' - 'cancelled_at' - 'updated_at')) THEN
    RAISE EXCEPTION 'rate_table_versions: una versión publicada solo se anula' USING ERRCODE = 'P0001';
  END IF;
  IF OLD.status = 'DRAFT' AND NEW.status = 'PUBLISHED' THEN
    IF NOT EXISTS (SELECT 1 FROM rate_rules WHERE version_id = NEW.id) THEN
      RAISE EXCEPTION 'rate_table_versions: una versión sin reglas no se publica' USING ERRCODE = 'P0001';
    END IF;
    IF EXISTS (
      SELECT 1 FROM rate_rules r WHERE r.version_id = NEW.id AND (
        (r.price_per_kg IS NOT NULL) <> (NEW.charge_basis IN ('WEIGHT', 'GREATER_OF', 'SUM'))
        OR (r.price_per_m3 IS NOT NULL) <> (NEW.charge_basis IN ('VOLUME', 'SUM'))
        OR (r.price_per_package IS NOT NULL) <> (NEW.charge_basis = 'PER_PACKAGE')
        OR (r.fixed_price IS NOT NULL) <> (NEW.charge_basis = 'FIXED'))) THEN
      RAISE EXCEPTION 'rate_table_versions: los precios de las reglas no son los de la forma de cobro'
        USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER "rate_versions_guard" BEFORE INSERT OR UPDATE ON "rate_table_versions"
  FOR EACH ROW EXECUTE FUNCTION "rate_versions_guard"();

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "goods_categories" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "goods_categories" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "goods_categories"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "rate_tables" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rate_tables" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "rate_tables"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "rate_table_versions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rate_table_versions" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "rate_table_versions"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);
ALTER TABLE "rate_rules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "rate_rules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "rate_rules"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034)
-- ============================================================================
-- yebo_app: el código de una categoría y el número y el tarifario de una versión no cambian. Solo las reglas de un
-- borrador se borran (al guardarlo se escriben de nuevo).
GRANT SELECT, INSERT ON "goods_categories", "rate_tables", "rate_table_versions" TO yebo_app;
GRANT SELECT, INSERT, DELETE ON "rate_rules" TO yebo_app;
GRANT UPDATE ("name", "accepted", "archived_at", "updated_at") ON "goods_categories" TO yebo_app;
GRANT UPDATE ("name", "archived_at", "updated_at") ON "rate_tables" TO yebo_app;
GRANT UPDATE ("revision", "status", "charge_basis", "volumetric_factor", "weight_step", "volume_step", "amount_step",
              "min_charge", "valid_from", "published_at", "cancelled_at", "updated_at")
  ON "rate_table_versions" TO yebo_app;
-- yebo_backoffice: el panel de YEBO los ve.
GRANT SELECT ON "goods_categories", "rate_tables", "rate_table_versions", "rate_rules" TO yebo_backoffice;

-- ============================================================================
-- Permiso rates.manage (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'rates.manage', 'PARCELS', 'Gestionar los tarifarios de encomiendas y las categorías de mercancía', false, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET "permission_codes" = "permission_codes" || ARRAY['rates.manage']::text[],
       "updated_at" = now()
 WHERE "code" = 'ADMIN' AND NOT ('rates.manage' = ANY ("permission_codes"));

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
       WHERE p.code = 'rates.manage'
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
