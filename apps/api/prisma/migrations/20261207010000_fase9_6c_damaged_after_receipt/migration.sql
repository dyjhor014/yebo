-- Fase 9.6c · Recibir un traslado en el celular (plan de la Fase 9, 9.6c; decisión P83).
--   shipment_transfer_items: un bulto ya recibido bien, o llegado de más, se puede marcar dañado mientras el traslado
--     sigue en camino o recibido en parte. Cambian solo el estado (RECIBIDO → DAÑADO), `damaged` y las notas; la
--     llegada y el cierre quedan. La incidencia de daño la agrega el servicio, como al recibirlo dañado.
--
-- Reversión (como yebo_owner): volver a la función de la 20261203010000_fase9_3_transfers y
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261207010000_fase9_6c_damaged_after_receipt';

CREATE OR REPLACE FUNCTION shipment_transfer_items_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st transfer_status;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- 9.6c: un bulto recibido (o llegado de más) se marca dañado mientras la recepción sigue: sin cambiar su llegada.
    IF (OLD.status, NEW.status) IN (('RECEIVED', 'DAMAGED'), ('EXTRA', 'EXTRA')) THEN
      SELECT status INTO st FROM shipment_transfers
       WHERE tenant_id = NEW.tenant_id AND id = NEW.transfer_id FOR SHARE;
      IF st NOT IN ('IN_TRANSIT', 'PARTIALLY_RECEIVED') OR OLD.damaged OR NOT NEW.damaged
         OR (NEW.id, NEW.tenant_id, NEW.transfer_id, NEW.package_id, NEW.created_at, NEW.received_at, NEW.closed_at)
            IS DISTINCT FROM
            (OLD.id, OLD.tenant_id, OLD.transfer_id, OLD.package_id, OLD.created_at, OLD.received_at, OLD.closed_at) THEN
        RAISE EXCEPTION 'Un bulto recibido solo se marca dañado mientras se recibe'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'transfer_items_damaged_later';
      END IF;
      RETURN NEW;
    END IF;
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
