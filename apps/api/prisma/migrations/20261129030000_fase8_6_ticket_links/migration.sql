-- Fase 8.6b · Enlace público del boleto (P27; etapa autorizada el 2026-11-29).
--   ticket_links: token de 256 bits por boleto. Se busca por su SHA-256 y se guarda CIFRADO (AES-256-GCM, AAD de fila y
--     columna) para volver a compartirlo. Uno vigente por boleto; revocar es definitivo; nada más cambia ni se borra.
--
-- Reversión (como yebo_owner; los enlaces ya enviados dejan de funcionar):
--   DROP TABLE "ticket_links"; DROP FUNCTION ticket_links_guard();
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261129030000_fase8_6_ticket_links';
-- CreateTable
CREATE TABLE "ticket_links" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "ticket_id" UUID NOT NULL,
    "token_hash" BYTEA NOT NULL,
    "token_ciphertext" BYTEA NOT NULL,
    "key_version" SMALLINT NOT NULL,
    "created_by_kind" "membership_change_actor" NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    "revoked_by_kind" "membership_change_actor",
    "revoked_by_id" UUID,

    CONSTRAINT "ticket_links_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ticket_links_tenant_id_ticket_id_idx" ON "ticket_links"("tenant_id", "ticket_id");

-- CreateIndex
CREATE UNIQUE INDEX "ticket_links_tenant_id_token_hash_key" ON "ticket_links"("tenant_id", "token_hash");

-- AddForeignKey
ALTER TABLE "ticket_links" ADD CONSTRAINT "ticket_links_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ticket_links" ADD CONSTRAINT "ticket_links_tenant_id_ticket_id_fkey" FOREIGN KEY ("tenant_id", "ticket_id") REFERENCES "tickets"("tenant_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- ============================================================================
-- Reglas
-- ============================================================================
ALTER TABLE "ticket_links"
  ADD CONSTRAINT "ticket_links_token" CHECK (
    octet_length("token_hash") = 32 AND octet_length("token_ciphertext") > 28 AND "key_version" >= 1),
  ADD CONSTRAINT "ticket_links_revoked" CHECK (
    num_nonnulls("revoked_at", "revoked_by_kind", "revoked_by_id") IN (0, 3)
    AND ("revoked_at" IS NULL OR "revoked_at" >= "created_at"));

-- Un enlace vigente por boleto: dos peticiones simultáneas comparten el mismo.
CREATE UNIQUE INDEX "ticket_links_one_active" ON "ticket_links"("tenant_id", "ticket_id") WHERE "revoked_at" IS NULL;

CREATE FUNCTION ticket_links_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un enlace de boleto no se borra' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF OLD.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'Un enlace revocado no cambia' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.ticket_id, NEW.token_hash, NEW.token_ciphertext, NEW.key_version,
      NEW.created_by_kind, NEW.created_by_id, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.tenant_id, OLD.ticket_id, OLD.token_hash, OLD.token_ciphertext, OLD.key_version,
      OLD.created_by_kind, OLD.created_by_id, OLD.created_at) THEN
    RAISE EXCEPTION 'Un enlace de boleto solo se revoca' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ticket_links_guard BEFORE UPDATE OR DELETE ON "ticket_links"
  FOR EACH ROW EXECUTE FUNCTION ticket_links_guard();

-- ============================================================================
-- RLS forzado (ADR-003, ADR-025)
-- ============================================================================
ALTER TABLE "ticket_links" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ticket_links" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ticket_links"
  USING (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = NULLIF(current_setting('app.tenant_id', true), '')::uuid);

-- ============================================================================
-- Privilegios (ADR-034). yebo_backoffice no los ve.
-- ============================================================================
GRANT SELECT, INSERT ON "ticket_links" TO yebo_app;
GRANT UPDATE ("revoked_at", "revoked_by_kind", "revoked_by_id") ON "ticket_links" TO yebo_app;
