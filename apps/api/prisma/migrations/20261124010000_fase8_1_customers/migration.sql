-- Fase 8.1 · Clientes y datos personales (data-dictionary §6; security §4–5; Ley N.º 29733 y DS 016-2024-JUS;
-- decisiones F8-Q3, F8-Q4 y F8-Q12 del responsable, 2026-11-25).
--   customers: de tenant (la empresa es la titular del banco de datos; YEBO, el encargado). Documento, teléfono,
--     teléfono de emergencia y correo CIFRADOS (AES-256-GCM, ADR-019, con su versión de clave) e índice ciego
--     HMAC-SHA256 por empresa para buscar por igualdad (el mismo DNI da índices distintos en dos empresas). Nombres,
--     nacionalidad, sexo y fecha de nacimiento en claro (los necesita el manifiesto). Sin DELETE: la anonimización
--     llega con las políticas de conservación.
--   data_processing_purposes: catálogo global de finalidades con su base legal y, si es consentimiento, el texto
--     vigente (por validar con un asesor legal).
--   consent_records: consentimientos de un cliente para finalidades con base legal CONSENT; un dato sensible exige
--     aceptación por escrito (trigger). Solo se revocan, una vez; uno vigente por cliente y finalidad.
--   personal_data_access_logs: cada revelación de un dato completo (customers.pii.read). Solo se agrega (trigger y
--     privilegios). Sin partición todavía: el volumen lo decide (data-dictionary la prevé particionada).
--   Permisos customers.manage y customers.pii.read (sensible), en la plantilla Administrador y sus roles.
--
-- Reversión (como yebo_owner; se pierden los clientes, sus consentimientos y su registro de accesos):
--   DROP TABLE "personal_data_access_logs", "consent_records", "data_processing_purposes", "customers";
--   DROP FUNCTION consent_records_guard(), personal_data_access_logs_append_only();
--   DROP TYPE "pii_access_purpose", "pii_field", "consent_channel", "legal_basis", "customer_sex",
--             "customer_doc_type";
--   -- Permisos: quitarlos de role_permissions (tenant a tenant), de la plantilla ADMIN y de permissions.
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261124010000_fase8_1_customers';
-- CreateEnum
CREATE TYPE "customer_doc_type" AS ENUM ('DNI', 'CE', 'PASSPORT', 'CPP', 'BIRTH_CERT');

-- CreateEnum
CREATE TYPE "customer_sex" AS ENUM ('FEMALE', 'MALE');

-- CreateEnum
CREATE TYPE "legal_basis" AS ENUM ('CONTRACT', 'LEGAL_OBLIGATION', 'CONSENT', 'LEGITIMATE_INTEREST');

-- CreateEnum
CREATE TYPE "consent_channel" AS ENUM ('COUNTER', 'AGENCY', 'ONLINE');

-- CreateEnum
CREATE TYPE "pii_field" AS ENUM ('DOC_NUMBER', 'PHONE', 'EMERGENCY_PHONE', 'EMAIL');

-- CreateEnum
CREATE TYPE "pii_access_purpose" AS ENUM ('SALE', 'BOARDING', 'MANIFEST', 'CUSTOMER_SERVICE', 'DATA_REQUEST');

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "given_names" TEXT NOT NULL,
    "last_names" TEXT NOT NULL,
    "doc_type" "customer_doc_type" NOT NULL,
    "doc_number_ciphertext" BYTEA NOT NULL,
    "doc_number_bidx" BYTEA NOT NULL,
    "nationality" TEXT NOT NULL,
    "sex" "customer_sex" NOT NULL,
    "birth_date" DATE,
    "phone_ciphertext" BYTEA,
    "phone_bidx" BYTEA,
    "emergency_phone_ciphertext" BYTEA,
    "email_ciphertext" BYTEA,
    "email_bidx" BYTEA,
    "key_version" SMALLINT NOT NULL,
    "created_by_kind" TEXT NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_processing_purposes" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "legal_basis" "legal_basis" NOT NULL,
    "sensitive" BOOLEAN NOT NULL,
    "consent_text" TEXT,
    "consent_text_version" TEXT,
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "data_processing_purposes_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "consent_records" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "purpose_code" TEXT NOT NULL,
    "text_version" TEXT NOT NULL,
    "channel" "consent_channel" NOT NULL,
    "written_acceptance" BOOLEAN NOT NULL,
    "granted_by_kind" TEXT NOT NULL,
    "granted_by_id" UUID NOT NULL,
    "granted_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_kind" TEXT,
    "revoked_by_id" UUID,

    CONSTRAINT "consent_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "personal_data_access_logs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "customer_id" UUID NOT NULL,
    "field" "pii_field" NOT NULL,
    "purpose" "pii_access_purpose" NOT NULL,
    "actor_kind" TEXT NOT NULL,
    "actor_id" UUID NOT NULL,
    "accessed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "personal_data_access_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customers_tenant_id_phone_bidx_idx" ON "customers"("tenant_id", "phone_bidx");

-- CreateIndex
CREATE INDEX "customers_tenant_id_email_bidx_idx" ON "customers"("tenant_id", "email_bidx");

-- CreateIndex
CREATE UNIQUE INDEX "customers_tenant_id_id_key" ON "customers"("tenant_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "customers_tenant_id_doc_type_doc_number_bidx_key" ON "customers"("tenant_id", "doc_type", "doc_number_bidx");

-- CreateIndex
CREATE INDEX "consent_records_tenant_id_customer_id_idx" ON "consent_records"("tenant_id", "customer_id");

-- CreateIndex
CREATE UNIQUE INDEX "consent_records_tenant_id_id_key" ON "consent_records"("tenant_id", "id");

-- CreateIndex
CREATE INDEX "personal_data_access_logs_tenant_id_customer_id_accessed_at_idx" ON "personal_data_access_logs"("tenant_id", "customer_id", "accessed_at");

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "consent_records" ADD CONSTRAINT "consent_records_purpose_code_fkey" FOREIGN KEY ("purpose_code") REFERENCES "data_processing_purposes"("code") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "personal_data_access_logs" ADD CONSTRAINT "personal_data_access_logs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "personal_data_access_logs" ADD CONSTRAINT "personal_data_access_logs_tenant_id_customer_id_fkey" FOREIGN KEY ("tenant_id", "customer_id") REFERENCES "customers"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;



-- ============================================================================
-- Reglas
-- ============================================================================
ALTER TABLE "customers"
  ADD CONSTRAINT "customers_names" CHECK (
    "given_names" = btrim("given_names") AND char_length("given_names") BETWEEN 1 AND 80
    AND "last_names" = btrim("last_names") AND char_length("last_names") BETWEEN 1 AND 80),
  ADD CONSTRAINT "customers_nationality" CHECK ("nationality" ~ '^[A-Z]{2}$'),
  ADD CONSTRAINT "customers_birth_date" CHECK ("birth_date" IS NULL OR "birth_date" >= DATE '1900-01-01'),
  -- Texto cifrado: IV (12) ‖ etiqueta (16) ‖ al menos 1 byte. Índice ciego: HMAC-SHA256 (32 bytes).
  ADD CONSTRAINT "customers_doc_number" CHECK (
    octet_length("doc_number_ciphertext") > 28 AND octet_length("doc_number_bidx") = 32),
  ADD CONSTRAINT "customers_phone" CHECK (
    ("phone_ciphertext" IS NULL) = ("phone_bidx" IS NULL)
    AND ("phone_ciphertext" IS NULL OR octet_length("phone_ciphertext") > 28)
    AND ("phone_bidx" IS NULL OR octet_length("phone_bidx") = 32)),
  ADD CONSTRAINT "customers_emergency_phone" CHECK (
    "emergency_phone_ciphertext" IS NULL OR octet_length("emergency_phone_ciphertext") > 28),
  ADD CONSTRAINT "customers_email" CHECK (
    ("email_ciphertext" IS NULL) = ("email_bidx" IS NULL)
    AND ("email_ciphertext" IS NULL OR octet_length("email_ciphertext") > 28)
    AND ("email_bidx" IS NULL OR octet_length("email_bidx") = 32)),
  ADD CONSTRAINT "customers_key_version" CHECK ("key_version" >= 1),
  ADD CONSTRAINT "customers_created_by" CHECK ("created_by_kind" IN ('MEMBERSHIP', 'PLATFORM_USER'));

ALTER TABLE "data_processing_purposes"
  ADD CONSTRAINT "data_processing_purposes_consent_text" CHECK (
    ("legal_basis" = 'CONSENT') = ("consent_text" IS NOT NULL)
    AND ("consent_text" IS NULL) = ("consent_text_version" IS NULL));

ALTER TABLE "consent_records"
  ADD CONSTRAINT "consent_records_text_version" CHECK (char_length("text_version") BETWEEN 1 AND 20),
  ADD CONSTRAINT "consent_records_granted_by" CHECK ("granted_by_kind" IN ('MEMBERSHIP', 'PLATFORM_USER')),
  ADD CONSTRAINT "consent_records_revoked" CHECK (
    ("revoked_at" IS NULL) = ("revoked_by_kind" IS NULL) AND ("revoked_at" IS NULL) = ("revoked_by_id" IS NULL)
    AND ("revoked_by_kind" IS NULL OR "revoked_by_kind" IN ('MEMBERSHIP', 'PLATFORM_USER')));

-- Un consentimiento vigente por cliente y finalidad (los revocados quedan como historial).
CREATE UNIQUE INDEX "consent_records_one_active" ON "consent_records" ("tenant_id", "customer_id", "purpose_code")
  WHERE "revoked_at" IS NULL;

ALTER TABLE "personal_data_access_logs"
  ADD CONSTRAINT "personal_data_access_logs_actor" CHECK ("actor_kind" IN ('MEMBERSHIP', 'PLATFORM_USER'));

-- Consentimiento: solo para finalidades con base legal CONSENT; uno sensible exige aceptación por escrito y la versión
-- vigente del texto. Después, solo se revoca una vez (nada más cambia).
CREATE FUNCTION consent_records_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE p record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT legal_basis, sensitive, consent_text_version INTO p
      FROM data_processing_purposes WHERE code = NEW.purpose_code;
    IF p.legal_basis IS DISTINCT FROM 'CONSENT' THEN
      RAISE EXCEPTION 'La finalidad % no se basa en el consentimiento', NEW.purpose_code
        USING ERRCODE = 'check_violation', CONSTRAINT = 'consent_records_purpose';
    END IF;
    IF p.sensitive AND NOT NEW.written_acceptance THEN
      RAISE EXCEPTION 'Un dato sensible exige el consentimiento por escrito'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'consent_records_written';
    END IF;
    IF NEW.text_version IS DISTINCT FROM p.consent_text_version THEN
      RAISE EXCEPTION 'El texto aceptado no es la versión vigente'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'consent_records_text';
    END IF;
    IF NEW.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'Un consentimiento nace vigente' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un consentimiento no se borra: se revoca' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL
     OR (NEW.id, NEW.tenant_id, NEW.customer_id, NEW.purpose_code, NEW.text_version, NEW.channel,
         NEW.written_acceptance, NEW.granted_by_kind, NEW.granted_by_id, NEW.granted_at)
        IS DISTINCT FROM
        (OLD.id, OLD.tenant_id, OLD.customer_id, OLD.purpose_code, OLD.text_version, OLD.channel,
         OLD.written_acceptance, OLD.granted_by_kind, OLD.granted_by_id, OLD.granted_at) THEN
    RAISE EXCEPTION 'Un consentimiento solo se revoca, una vez' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER consent_records_guard BEFORE INSERT OR UPDATE OR DELETE ON "consent_records"
  FOR EACH ROW EXECUTE FUNCTION consent_records_guard();

-- Registro de accesos: solo se agrega (también para el dueño de la tabla).
CREATE FUNCTION personal_data_access_logs_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'El registro de accesos a datos personales solo se agrega' USING ERRCODE = 'insufficient_privilege';
END $$;
CREATE TRIGGER personal_data_access_logs_append_only BEFORE UPDATE OR DELETE ON "personal_data_access_logs"
  FOR EACH ROW EXECUTE FUNCTION personal_data_access_logs_append_only();

-- ============================================================================
-- Finalidades (catálogo global). Los textos de consentimiento son una propuesta: validarlos con un asesor legal.
-- ============================================================================
INSERT INTO "data_processing_purposes"
  ("code", "name", "description", "legal_basis", "sensitive", "consent_text", "consent_text_version", "sort_order")
VALUES
  ('TRANSPORT_CONTRACT', 'Contrato de transporte',
   'Vender el pasaje, emitir el boleto y atender el viaje del pasajero.', 'CONTRACT', false, NULL, NULL, 10),
  ('PASSENGER_MANIFEST', 'Manifiesto de pasajeros',
   'Registrar a los pasajeros en el manifiesto o la lista que exige la autoridad de transporte.',
   'LEGAL_OBLIGATION', false, NULL, NULL, 20),
  ('TRAVEL_HEALTH_CARE', 'Atención durante el viaje',
   'Saber que la pasajera está gestando, solo para brindarle atención y seguridad durante el viaje.',
   'CONSENT', true,
   'Autorizo a la empresa a registrar que estoy gestando, solo para brindarme atención y seguridad durante el viaje. '
   || 'Este dato no se usará para ningún otro fin y puedo revocar esta autorización en cualquier momento.', '1', 30),
  ('MARKETING', 'Promociones y novedades',
   'Enviar promociones y novedades de la empresa.', 'CONSENT', false,
   'Acepto recibir promociones y novedades de la empresa. Puedo darme de baja en cualquier momento.', '1', 40);

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "customers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "customers" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "customers"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE "consent_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "consent_records" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "consent_records"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

ALTER TABLE "personal_data_access_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "personal_data_access_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "personal_data_access_logs"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034). yebo_backoffice NO ve clientes ni su registro (minimización: YEBO es el encargado).
-- ============================================================================
GRANT SELECT ON "data_processing_purposes" TO yebo_app, yebo_backoffice;
GRANT SELECT, INSERT ON "customers" TO yebo_app;
GRANT UPDATE ("given_names", "last_names", "doc_type", "doc_number_ciphertext", "doc_number_bidx", "nationality",
              "sex", "birth_date", "phone_ciphertext", "phone_bidx", "emergency_phone_ciphertext", "email_ciphertext",
              "email_bidx", "key_version", "updated_at")
  ON "customers" TO yebo_app;
GRANT SELECT, INSERT ON "consent_records" TO yebo_app;
GRANT UPDATE ("revoked_at", "revoked_by_kind", "revoked_by_id") ON "consent_records" TO yebo_app;
GRANT SELECT, INSERT ON "personal_data_access_logs" TO yebo_app;

-- ============================================================================
-- Permisos customers.manage y customers.pii.read (fuente: permission-catalog.ts)
-- ============================================================================
INSERT INTO "permissions" ("id", "code", "module_code", "description", "is_sensitive", "updated_at") VALUES
  (gen_random_uuid(), 'customers.manage', 'CUSTOMERS',
   'Buscar, registrar y corregir clientes y sus consentimientos (datos personales enmascarados)', false, now()),
  (gen_random_uuid(), 'customers.pii.read', 'CUSTOMERS',
   'Ver completos el documento, los teléfonos y el correo de un cliente (cada acceso queda registrado)', true, now())
ON CONFLICT ("code") DO NOTHING;

UPDATE "role_templates" SET "permission_codes" = "permission_codes" || ARRAY['customers.manage', 'customers.pii.read']::text[],
       "updated_at" = now()
 WHERE "code" = 'ADMIN' AND NOT ('customers.manage' = ANY ("permission_codes"));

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
       WHERE p.code IN ('customers.manage', 'customers.pii.read')
      ON CONFLICT DO NOTHING;
    UPDATE "tenant_memberships" m SET "permissions_version" = m.permissions_version + 1, "updated_at" = now()
     WHERE EXISTS (SELECT 1 FROM "membership_roles" mr JOIN "roles" r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
                   JOIN "role_templates" rt ON rt.id = r.template_id AND rt.code = 'ADMIN'
                    WHERE mr.tenant_id = m.tenant_id AND mr.membership_id = m.id);
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;
