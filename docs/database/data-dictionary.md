# Diccionario de datos

**Columnas comunes (no se repiten en las tablas):** `id uuid PK` (v7), `tenant_id uuid NOT NULL` (salvo 🌐), `created_at timestamptz`, `updated_at timestamptz`.

**Notación:**
- `→ tabla` = FK (compuesta con `tenant_id` en tablas de tenant).
- `?` = nullable.
- `enc` = cifrado a nivel de campo.
- `bidx` = índice ciego HMAC.
- `snap` = snapshot JSON validado por un esquema Zod versionado (`schema_version` dentro del JSON).

Los `enum` son cerrados; los `→ catálogo` son tablas extensibles.

---

## 1. Plataforma SaaS

### 🌐 tenants
| Columna | Tipo | Notas |
|---|---|---|
| slug | citext UNIQUE | Subdominio por defecto |
| legal_name | text | Razón social |
| trade_name | text | Nombre comercial |
| tax_id_type, tax_id | text | RUC u otro; UNIQUE (tax_id_type, tax_id) |
| fiscal_address, phones, emails | text / jsonb | Contactos validados por esquema |
| status | enum `TRIAL, ACTIVE, PAST_DUE, SUSPENDED, CANCELLED, EXPIRED` | Solo cambia por máquina de estados + `tenant_status_history` |
| timezone | text | Default `America/Lima` |
| default_currency | char(3) | `PEN` |
| trial_ends_at, activated_at, cancelled_at | timestamptz? | |
| status_changed_at | timestamptz | Inicio del estado vigente; desde él se cuentan los días de gracia de `PAST_DUE` (Fase 4.3a) |

### 🌐 tenant_domains
`tenant_id → tenants`, `host citext UNIQUE`, `kind enum SUBDOMAIN|CUSTOM`, `is_primary bool` (único parcial por tenant), `verification_status enum PENDING|VERIFIED|FAILED`, `verified_at?`.

### tenant_settings (1:1)
`require_delivery_pin bool NOT NULL DEFAULT false` · `delivery_pin_max_attempts int DEFAULT 5` · `booking_hold_minutes int` (5 a 60 desde la Fase 8.2) · `passenger_required_fields text[]` (8.2: datos opcionales del pasajero que la empresa exige) · `infant_fare_amount numeric(14,2) DEFAULT 0` (8.2) · `counter_grace_minutes int DEFAULT 0` (8.3, 0 a 720: margen del mostrador tras la salida programada) · `passenger_weight_kg numeric(6,3)?` (10.4, 1 a 300: kg que suma cada pasajero en la tolva compartida; NULL: sin fijar, no se venden pasajes en ella) · `allow_partial_payments bool` · `require_recipient_id_on_delivery bool` · `exceptional_delivery_enabled bool DEFAULT false` · `exceptional_delivery_second_approval_threshold numeric(14,2)?` · `exceptional_delivery_required_evidence text[]` · `public_tracking_show_recipient_initials bool` · `settings jsonb` (resto, validado por esquema). PK `tenant_id`. Valores iniciales del alta en [phase-4-plan](../development/phase-4-plan.md) (4.3a).

### tenant_services
`modality enum LAND|RIVER` · `service enum PASSENGER|PARCEL|CARGO|VEHICLE_TRANSPORT` · `enabled bool`. UNIQUE (tenant_id, modality, service). Nuevas modalidades = nuevo valor del enum vía migración (decisión consciente: la modalidad cambia reglas de negocio). Un módulo de servicio del plan solo es efectivo si la empresa opera ese servicio (multitenancy §6).

### tenant_status_history
`from_status?` (nulo = alta), `to_status`, `reason text`, `actor_platform_user_id?` (nulo = job de estados), `occurred_at`. Append-only (trigger). RLS de tenant.

### tenant_operation_overrides
`category enum USERS_ADD`, `valid_from`, `valid_to` (obligatorio; como mucho 30 días), `reason`, `granted_by_platform_user_id`, `ended_at?`, `ended_by_platform_user_id?`. Excepción temporal de YEBO a la matriz de estados (multitenancy §5.2, nota 2), solo en `SUSPENDED` y `EXPIRED`. Decisión del 2026-11-10 (Fase 4.3a).

### 🌐 modules
`code text UNIQUE` (`PASSENGERS`, `PARCELS`, `CARGO`, `VEHICLE_TRANSPORT`, `EINVOICING`, `AGENCIES`, `OWNER_SETTLEMENTS`, `WHITE_LABEL`, `OFFLINE_OPS`…), `name`, `description`, `is_active`.

### 🌐 plans / plan_versions / plan_version_modules
- **plans:** `code UNIQUE`, `name`, `description`, `status enum DRAFT|ACTIVE|RETIRED`.
- **plan_versions:** `plan_id → plans`, `version int` (UNIQUE plan_id+version), `status enum DRAFT|PUBLISHED|RETIRED`, `currency`, `base_price numeric(14,2)`, `billing_interval enum MONTHLY|QUARTERLY|YEARLY`, `included_users int`, `extra_user_price numeric(14,2)`, `usage_metric enum PEAK_DAILY|AVERAGE_DAILY|END_OF_PERIOD` (default `PEAK_DAILY`, D5), `daily_aggregation enum PEAK_CONCURRENT|DISTINCT_ACTIVE` (default `PEAK_CONCURRENT`), `min_active_seconds int DEFAULT 0`, `trial_days int`, `limits jsonb` (sucursales, vehículos, almacenamiento GB; esquema validado), `suspension_policy jsonb` (por defecto: 7 días de gracia en PAST_DUE, 30 días de cierre en CANCELLED, matriz de operaciones de multitenancy §5), `published_at`, `retired_at`, `created_by_id → platform_users`. **Inmutable al publicarse** (trigger: solo admite `PUBLISHED → RETIRED`; sus módulos tampoco cambian). Implementado en la Fase 4.2.
- **plan_version_modules:** `plan_version_id`, `module_id`, `config jsonb?`. PK compuesta.

### tenant_module_overrides
`module_id → modules`, `effect enum GRANT|REVOKE`, `valid_from`, `valid_to?`, `reason`, `granted_by_platform_user_id`, `ended_at?`, `ended_by_platform_user_id?`. No se borra: se termina y queda en el historial. REVOKE gana sobre GRANT.

### subscriptions
`plan_version_id → plan_versions`, `status enum TRIALING|ACTIVE|PAST_DUE|SUSPENDED|CANCELLED|EXPIRED`, `current_period_start`, `current_period_end`, `cancel_at?`, `grace_until?`, `price_override jsonb?` (acuerdos comerciales especiales, auditado). Una sola suscripción vigente: `is_current` (TRUE o NULL, con CHECK) y `UNIQUE (tenant_id, is_current)`; sustituye al índice único parcial por estado, que Prisma no representa (prueba de deriva, ADR-024).

### billing_periods
`subscription_id`, `period_start date`, `period_end date` (fechas locales), `timezone text` (copiada del tenant al abrir; fija durante el período), `status enum OPEN|CLOSING|CLOSED`. UNIQUE (subscription_id, period_start). Tras `CLOSED`, un trigger bloquea cambios en el período, sus snapshots y su cálculo. Fase 4.5: `period_end` exclusivo, `is_trial`, `closed_at`, `cut_off?` (upgrade a mitad de período: fin real y prorrateo); de tenant (RLS). `subscriptions.next_plan_version_id?`: downgrade programado para el período siguiente.

### usage_daily_snapshots
`usage_date date`, `timezone text`, `day_range tstzrange`, `peak_concurrent int`, `distinct_active int`, `status enum PROVISIONAL|FINAL`, `algorithm_version int`, `detail jsonb` (IDs de membresías contadas e intervalos), `computed_at`. UNIQUE (tenant_id, usage_date). Ver [billing.md](../modules/billing.md). Fase 4.4: solo se guardan los `FINAL` (inmutables por trigger); el día en curso se calcula al vuelo como `PROVISIONAL`. `detail` = intervalos recortados al día y `minActiveSeconds` aplicado.

### usage_period_calculations
`billing_period_id UNIQUE`, `usage_metric`, `daily_aggregation`, `metric_value int` (p. ej. pico), `included_users`, `extra_users`, `base_amount`, `extra_amount`, `total_amount`, `currency`, `plan_version_snapshot snap`, `daily_series jsonb`, `computed_at`. Inmutable.

### platform_invoices / platform_invoice_lines / subscription_payments
- **platform_invoices:** `code UNIQUE`, `billing_period_id?`, `status enum DRAFT|ISSUED|PAID|PARTIALLY_PAID|VOID|OVERDUE`, `issue_date`, `due_date`, `currency`, `subtotal`, `tax`, `total`, `balance`, `fiscal_document_ref jsonb?` (comprobante emitido por YEBO a la empresa, vía el mismo puerto de facturación con la configuración de la plataforma).
- **lines:** `kind enum BASE|EXTRA_USERS|ADDON|ADJUSTMENT|CREDIT`, `description`, `quantity`, `unit_price`, `amount`.
- **subscription_payments:** `platform_invoice_id`, `amount`, `method`, `reference`, `paid_at`, `recorded_by_platform_user_id`, `evidence_asset_id?`, `status enum CONFIRMED|REVERSED`. Registro manual en el MVP (sin pagos simulados). Fase 4.5: las tres tablas son de tenant (RLS); código de factura `YB-AAAAMM-XXXXXXXX`; importes de la factura inmutables (solo cambian estado y saldo); `plan_versions.payment_terms_days` y `tax_rate` (0 hasta validar S5). Fase 4.7b: `reversed_at`, `reversed_by_platform_user_id` y `reversal_reason` (las tres o ninguna, CHECK `subscription_payments_reversal`); el trigger `subscription_payments_reversal_only` solo admite `CONFIRMED → REVERSED` sin tocar el resto de la fila, y los pagos nunca se borran.

### support_incidents / incident_comments / incident_events / incident_attachments
- **support_incidents:** `code UNIQUE`, `reported_by_membership_id?`, `reported_by_platform_user_id?`, `category → incident_categories (catálogo)`, `priority enum LOW|MEDIUM|HIGH|CRITICAL`, `status enum OPEN|IN_PROGRESS|WAITING_CUSTOMER|RESOLVED|CLOSED`, `title`, `description`, `assignee_platform_user_id?`, `resolved_at?`, `closed_at?`.
- **comments:** `author_kind`, `author_id`, `body`, `visibility enum PUBLIC|INTERNAL`.
- **events:** cambios de estado, asignación y prioridad (append-only).
- **attachments:** `file_asset_id`.

### 🌐 platform_users / support_access_grants
- **platform_users:** `email citext UNIQUE`, `password_hash`, `mfa_secret enc`, `status`, `platform_role` (o una tabla de roles de plataforma).
  - *Fase 4.1 (2026-11-10):* `role enum SUPERADMIN|BILLING|SUPPORT|VIEWER` (permisos `platform.*` en código), `status enum ACTIVE|DISABLED`, `password_hash?` (nulo hasta usar el enlace de configuración), `mfa_secret_ciphertext` + `mfa_key_version` (AES-256-GCM), `mfa_enabled_at?`, `mfa_last_step?` (anti-reutilización TOTP), `created_by_id?`. Tablas nuevas: **`platform_sessions`** (hash SHA-256 del token opaco, caducidades, revocación), **`platform_setup_tokens`** (enlace de un solo uso, ≤ 72 h) y **`platform_audit_logs`** (append-only; `tenant_id?` de la empresa afectada). Solo `yebo_backoffice`.
- **support_access_grants:** `tenant_id`, `platform_user_id`, `reason`, `incident_id?`, `scope enum READ_ONLY|FULL`, `starts_at`, `expires_at`, `revoked_at?`, `approved_by_membership_id?` (si la empresa exige aprobación).
  - *Fase 4.6 (2026-11-10):* de tenant (RLS), no global; ventana ≤ 8 h; copia de `staff_name` y `staff_email`; `requires_approval`, `approved_at?`, `revoked_by_kind?` y `revoked_by_id?`. Tablas nuevas: **`support_handoffs`** (código de un solo uso, 60 s), **`support_sessions`** (sesión opaca, 30 min de inactividad) y **`support_access_logs`** (cada petición, append-only). `tenant_settings.support_requires_approval`. `incident_id` queda fuera (F4-Q5).

## 2. Identidad y acceso

### 🌐 users
`email citext UNIQUE`, `email_verified_at?`, `password_hash text` (Argon2id), `full_name`, `phone? enc`, `mfa_secret? enc`, `mfa_enabled bool`, `status enum ACTIVE|DISABLED|LOCKED`, `last_login_at?`, `password_changed_at`.

### tenant_memberships
`user_id → users`, `status enum INVITED|ACTIVE|SUSPENDED|REVOKED`, `kind enum HUMAN` (reservado para extensiones), `billable bool DEFAULT true` (solo modificable por la plataforma), `display_name?`, `default_branch_id?`, `permissions_version int`, `agency_id?` (si es usuario de agencia externa). UNIQUE (tenant_id, user_id).

### membership_status_history
`membership_id`, `status`, `billable bool`, `user_active bool`, `effective_billable bool` (ACTIVE ∧ billable ∧ usuario activo), `valid_from timestamptz` (siempre `now()` del servidor), `valid_to timestamptz?`, `user_id`, `changed_by_kind enum MEMBERSHIP|USER|PLATFORM_USER|SYSTEM`, `changed_by_id?` (solo `SYSTEM` sin id), `reason?`. **Fuente de la medición D5.** Implementado en la Fase 4.4: la escriben triggers `SECURITY INVOKER` en `tenant_memberships` y `users`, en la misma transacción que el cambio; `effective_billable` lo garantiza un `CHECK`. El autor lo declara cada servicio en la transacción y lo copian los triggers; sin autor, un rol de ejecución no puede cambiar membresías ni usuarios. `EXCLUDE USING gist (membership_id WITH =, tstzrange(valid_from, valid_to) WITH &&)`; un trigger impide fechas retroactivas, `DELETE` y cualquier `UPDATE` que no sea cerrar `valid_to` de la fila vigente.

### roles / role_permissions / membership_roles / 🌐 role_templates / 🌐 permissions
- **permissions 🌐:** `code text UNIQUE` (`shipments.deliver`), `module_code`, `description`, `is_sensitive bool`.
- **role_templates 🌐:** `code`, `name`, `permission_codes text[]`.
- **roles:** `name`, `template_id?`, `is_system bool`, `archived_at?`. UNIQUE (tenant_id, name).
- **role_permissions:** (`role_id`, `permission_id`) PK.
- **membership_roles:** (`membership_id`, `role_id`) PK.

### membership_branch_scopes
(`membership_id`, `branch_id`) PK. Si no hay filas, la membresía accede a todas las sucursales. Fase 6.1 (F6-Q4): se gestiona con `roles.assign` y sube la versión de permisos de la membresía; se aplica a partir de la venta (Fase 8).

### membership_invitations
`email citext` (normalizado), `role_ids uuid[]` (1–20), `token_hash bytea` (SHA-256 del secreto, UNIQUE), `expires_at` (72 h; máximo 7 días por CHECK), `invited_by_membership_id?` **o** `invited_by_platform_user_id?` (exactamente uno), `accepted_at?`, `accepted_membership_id?`, `revoked_at?`, `created_at`. RLS de tenant: el token del enlace lleva el id del tenant (`<tenant>.<secreto>`) para fijar el contexto antes de buscar el hash. Fase 4.3b.

### 🌐 identity_sessions / tenant_sessions / refresh_tokens / authorization_codes / password_reset_tokens
Ver [identity-and-sessions.md](../architecture/identity-and-sessions.md).
- **identity_sessions:** `user_id`, `ip`, `user_agent`, `mfa_verified_at?`, `auth_methods text[]`, `last_seen_at`, `idle_expires_at`, `absolute_expires_at`, `revoked_at?`, `revoke_reason?`. Cookie `__Host-yebo_hub` (solo el hub).
- **tenant_sessions:** `identity_session_id`, `user_id`, `tenant_id`, `membership_id`, `host`, `device_id?`, `last_seen_at`, `idle_expires_at`, `absolute_expires_at`, `revoked_at?`, `revoke_reason?`.
  - FK compuestas `(identity_session_id, user_id)` → `identity_sessions` y `(tenant_id, user_id, membership_id)` → `tenant_memberships`.
  - **Excepción global con `tenant_id`** (sin RLS de tenant).
  - Se verifica en PostgreSQL en cada request (Fase 3.2a: sin réplica en Redis).
- **refresh_tokens:** `tenant_session_id` (= familia), `token_hash bytea UNIQUE` (SHA-256, 32 bytes), `parent_id?` (FK compuesta a la misma sesión; `UNIQUE (tenant_session_id, parent_id)` = un único sucesor), `rotated_at?` (ventana de gracia de 20 s), `successor_ciphertext bytea?` (sucesor cifrado, 61 bytes, solo en tokens rotados), `expires_at`, `revoked_at?`.
  - *Fase 3.2a:* `successor_id` no existe; el sucesor se obtiene por `parent_id`.
- **Privilegios (Fase 3.2a):** las tres tablas, solo con `yebo_identity` (SELECT, INSERT, UPDATE; sin DELETE). `revoke_reason` es el enum `session_revoke_reason`.
- **authorization_codes:** `code_hash bytea UNIQUE` (SHA-256, 32 bytes), `user_id`, `tenant_id`, `identity_session_id` (FK compuesta con `user_id`), `redirect_uri` (CHECK: `https://<redemption_host>/auth/callback`), `redemption_host citext`, `code_challenge` (43 caracteres), `code_challenge_method` (CHECK `S256`), `expires_at` (60 s; CHECK ≤ 65 s), `consumed_at?`, `tenant_session_id?` (sesión emitida; se revoca si el código se reutiliza).
  - *Fase 3.2b:* excepción global con `tenant_id`; solo `yebo_identity` (SELECT, INSERT, UPDATE).
- **password_reset_tokens:** `token_hash`, `user_id`, `expires_at`, `used_at?`.

### service_accounts / api_keys
- **service_accounts:** `name`, `scopes text[]`, `status`.
- **api_keys:** `service_account_id`, `prefix`, `key_hash UNIQUE`, `last_used_at`, `expires_at?`, `revoked_at?`. Nunca facturables.

### devices
`name`, `kind enum POS|BOARDING_PWA|WAREHOUSE_SCANNER`, `public_key`, `registered_by_membership_id`, `branch_id?`, `status enum ACTIVE|REVOKED`, `last_sync_at?`.

## 3. Organización y canales

### locations
`name`, `kind → location_kinds (catálogo: ciudad, puerto, embarcadero, terminal)`, `ubigeo?`, `region?`, `lat?`, `lng?`, `tax_zone_code?` (para reglas tributarias regionales), `archived_at?`. UNIQUE (tenant_id, name). Fase 6.1: `location_kinds` 🌐 es global (`code` PK: `CITY`, `PORT`, `LANDING`, `TERMINAL`); `ubigeo` de 6 dígitos (INEI); latitud y longitud van juntas.

### branches
`location_id`, `code`, `name`, `address`, `phones jsonb`, `is_pickup_point bool`, `is_reception_point bool`, `archived_at?`. UNIQUE (tenant_id, code). Fase 6.1: el `code` (`^[A-Z0-9][A-Z0-9-]{0,11}$`) no cambia (privilegio por columna); cada sucursal nace con su mostrador.

### warehouses / warehouse_bins
- **warehouses:** `branch_id?`, `code`, `name`, `kind enum AGENCY|SORTING_CENTER|DEPOT`, `archived_at?`.
- **warehouse_bins:** `warehouse_id`, `code`, `description`.

### sales_channels
`code`, `name`, `kind enum COUNTER|ONLINE|EXTERNAL_AGENCY|CALL_CENTER|API`, `branch_id?`, `is_active`. Fase 6.1: `COUNTER` ⇔ con sucursal, UNIQUE (tenant_id, branch_id, kind) (un mostrador por sucursal); `ONLINE` ⇔ `code = 'ONLINE'` (uno por empresa, creado en el alta). La clase, el código y la sucursal no cambian. Fase 6.5: `agency_id?`; `EXTERNAL_AGENCY` ⇔ con agencia, UNIQUE (tenant_id, agency_id) (un canal por agencia, código `AGENCIA-<RUC>`). La agencia del canal no cambia.

### agencies (módulo `AGENCIES`, D7 — por validar)
Fase 6.5 (registro mínimo, F6-Q2): `name`, `tax_id` (RUC de 11 dígitos; único por empresa y sin cambios después del alta), `contact_name?`, `contact_phone?`, `contact_email?`, `archived_at?`. Su canal de venta es la fila de `sales_channels` con su `agency_id`, creada en la misma transacción. El estado se expresa como en el resto de la fase: archivada (`archived_at`, su canal inactivo) o activa, y su canal se puede pausar sin archivarla. Con la venta y la liquidación (fases 8 y 11, D7 validado): `legal_name`, `settlement_frequency?` y lo que pida la liquidación.

### agency_commission_rules
`agency_id`, `service enum`, `route_id?`, `calc enum PERCENT|FIXED_PER_UNIT`, `value numeric`, `valid_from`, `valid_to?`, `priority int`.

### agency_users
(`agency_id`, `membership_id`). Permite identificar al vendedor de agencia.

### document_sequences
`scope text` (`TICKET`, `SHIPMENT`, `PACKAGE`, `TRANSFER`, `CARGO`, `SALE`, `MANIFEST`), `branch_id?`, `prefix`, `next_value bigint`, `padding int`. UNIQUE (tenant_id, scope, branch_id) con `NULLS NOT DISTINCT`. Incremento con `UPDATE … RETURNING`.

## 4. Flota y layouts

### 🌐 vehicle_type_catalog / vehicle_types
- **vehicle_type_catalog 🌐:** sugerencias (bus, minivan, auto, lancha, motonave…).
- **vehicle_types:** `name`, `modality enum LAND|RIVER`, `catalog_id?`, `attributes_schema jsonb?`. Abierto y extensible por el tenant.

### vehicles
`code`, `name`, `vehicle_type_id`, `registration_id` (placa o matrícula), `modality`, `status enum ACTIVE|MAINTENANCE|OUT_OF_SERVICE|RETIRED`, `ownership enum OWN|THIRD_PARTY`, `nominal_capacity jsonb` (pasajeros, kg, m³), `features jsonb`, `photo_asset_ids uuid[]`. UNIQUE (tenant_id, code) y (tenant_id, registration_id).

### vehicle_documents
`vehicle_id`, `doc_type → catálogo` (SOAT, revisión técnica, certificado de matrícula, certificado de seguridad), `number`, `issued_at?`, `expires_at?`, `file_asset_id?`.

### vehicle_layouts / layout_versions
- **vehicle_layouts:** `name`, `modality`, `vehicle_type_id?`, `archived_at?`.
- **layout_versions:** `layout_id`, `version int`, `status enum DRAFT|PUBLISHED|ARCHIVED`, `decks int`, `canvas jsonb` (ancho, alto, grilla), `background_asset_id?` (PNG/JPG/SVG solo como referencia visual), `published_at?`. **Inmutable al publicarse** (trigger). UNIQUE (layout_id, version). Fase 6.3: `document jsonb` (el borrador que guarda el editor, `LayoutDocumentSchema`), `draft_slot` (un borrador por layout), `total_persons?` (aforo total de la unidad: pool `PERSONS` de alcance `VEHICLE`), `published_by_kind`/`published_by_id`; `background_asset_id` se pospone. Al publicar, el documento se materializa en zonas, elementos y reglas.

### layout_zones
`layout_version_id`, `code`, `name`, `kind → zone_kinds (catálogo: SEATING, VIP, CABINS, FREE_ZONE, HAMMOCK, LUGGAGE, HOLD, CARGO_DECK, VEHICLE_DECK; CABINS añadido en la 6.3 para los camarotes; TRUCK_BED, en la 10.4: la tolva, con PERSONS y WEIGHT_KG a la vez)`, `service enum`, `allocation_mode enum ASSIGNED|POOLED`, `deck int`, `geometry jsonb`, `price_class_code?`, `constraints jsonb` (largo/ancho/alto máximos, kg por unidad, kg/m², rampa).

### layout_elements
`layout_version_id`, `zone_id?`, `parent_element_id?` (camarote → camas), `kind enum SEAT|BED|CABIN|VEHICLE_SLOT|AISLE|STAIRS|DOOR|WC|LABEL|OTHER`, `code` (p. ej. `12A`, `C3-B1`), `is_assignable bool` (un camarote con camas hijas no es asignable: se vende asignando todas sus camas, ver capacity-and-inventory §3 ej. D), `sellable_as_unit bool` (permite vender el camarote completo), `x`, `y`, `w`, `h`, `rotation numeric`, `deck int`, `capacity int` (cama compartida = 2), `price_class_code?`, `attributes jsonb`. UNIQUE (layout_version_id, code).

### capacity_rules
`zone_id`, `dimension enum PERSONS|UNITS|WEIGHT_KG|VOLUME_M3|LINEAR_M`, `capacity numeric(14,3)`. Fase 6.3: zonas, elementos y reglas solo se insertan al publicar su versión (trigger) y nunca cambian; las dimensiones que admite cada tipo de zona están en `ZONE_RULES` (`@yebo/contracts`).

### vehicle_layout_assignments
`vehicle_id`, `layout_version_id` (PUBLISHED), `valid_from`, `valid_to?`. Exclusión de solapamiento por vehículo. Fase 6.3: rango `[valid_from, valid_to)` de fechas (`EXCLUDE USING gist` con `daterange`); solo de una versión publicada (trigger); se termina con `valid_to`, no se borra.

### 🌐 equipment_catalog / tenant_equipment_items / vehicle_equipment (Fase 7.E1)
- **equipment_catalog 🌐:** `code` (PK), `name`, `modality?` (`LAND`, `RIVER` o NULL = general), `category enum SAFETY|EMERGENCY|OPERATION`, `tracks_expiry`, `tracks_serial`, `reference?` (referencia normativa **orientativa**), `sort_order`. Sugerencias de YEBO; no son obligatorias.
- **tenant_equipment_items:** catálogo propio de la empresa (`name` único activo por empresa sin distinguir mayúsculas, `modality?`, `category`, `tracks_expiry`, `tracks_serial`, `description?`, `archived_at?`).
- **vehicle_equipment:** lo declarado por una unidad, con sus propios datos: `vehicle_id`, `catalog_code?` o `tenant_item_id?` (origen, no ambos), `name`, `category`, `quantity` (1 a 100 000), `description?`, `status enum OPERATIVE|DETERIORATED|INOPERATIVE|UNVERIFIED`, `expires_on?`, `serial_number?`, `archived_at?` («eliminar» = archivar). Sin DELETE. Herramienta **opcional**: una unidad sin equipamiento es válida.

### vehicle_inspections / vehicle_inspection_items / vehicle_inspection_evidence (Fase 7.E1)
- **vehicle_inspections:** `vehicle_id`, `trip_id?` (de la misma unidad, trigger), `rectifies_id?` y `rectification_reason?` (rectificación de una completada de la misma unidad), `status enum DRAFT|COMPLETED|COMPLETED_WITH_OBSERVATIONS`, copia de la unidad (`vehicle_code`, `vehicle_name`, `vehicle_registration`), `general_notes?`, `started_at` y `started_by_kind/id`, `completed_at?` y `completed_by_kind/id?`, conteos (`conforming_count`, `observed_count`, `not_operational_count`, `not_available_count`) al completar. Completar exige todos los resultados y conteos exactos (trigger); completada no cambia ni se borra; un borrador se puede descartar.
- **vehicle_inspection_items:** copia histórica de cada elemento (`vehicle_equipment_id?`, `seq`, `name`, `category`, `declared_quantity`, `declared_status`, `serial_number?`, `expires_on?`) y su `result enum CONFORMING|OBSERVED|NOT_OPERATIONAL|NOT_AVAILABLE`, `found_quantity?`, `observation?`. No cambia al editar el equipamiento de la unidad.
- **vehicle_inspection_evidence:** foto de un elemento o general (`item_id?`, `file_asset_id` único), solo en borrador. `file_assets.kind = INSPECTION_EVIDENCE`: privada, JPEG recodificado sin metadatos, hasta 5 MB.

### vehicle_owners / settlement_schemes / vehicle_ownership_agreements (módulo `OWNER_SETTLEMENTS`, D6 — por validar)
- **vehicle_owners:** `party_kind enum PERSON|COMPANY`, `name`, `doc_type`, `doc_number enc` + `bidx`, `contact jsonb enc`, `bank_info jsonb enc?`.
- **settlement_schemes:** `code` (`PERCENT_OF_REVENUE`, `FIXED_PER_TRIP`, `HYBRID`…), `params_schema jsonb`, `is_active`. Nuevos esquemas = datos + validador de código.
- **vehicle_ownership_agreements:** `vehicle_id`, `owner_id`, `scheme_id`, `params jsonb` (validado contra `params_schema`), `valid_from`, `valid_to?`, `status`.

## 5. Rutas, programación y viajes

### routes / route_stops
- **routes:** `code`, `name`, `modality`, `status enum ACTIVE|ARCHIVED`.
- **route_stops:** `route_id`, `seq int`, `location_id`, `offset_minutes int` (desde el origen), `dwell_minutes int`, `allows_boarding bool`, `allows_alighting bool`, `path_to_next jsonb?` (traza GeoJSON hasta la parada siguiente, F7-Q9). UNIQUE (route_id, seq). Los km no se guardan: se calculan de la traza o, sin ella, en línea recta entre las coordenadas de las ubicaciones (Fase 7.1). Las reglas de la ruta entera las comprueba un trigger diferido.

### fares
`route_id`, `origin_location_id`, `destination_location_id`, `service enum` (PASSENGER o VEHICLE_TRANSPORT en la Fase 7.2; encomiendas y carga tienen su tarifario en las fases 9 y 10: por peso, por volumen o por ambos, según decida cada empresa), `price_class_code` (GENERAL, VIP, CAMA, CAMAROTE, HAMACA…), `currency` (PEN), `amount numeric(7,2)` (> 0), `valid_from date`, `valid_to date?`, `status enum ACTIVE|CANCELLED`, `cancelled_at?`. Índice (tenant_id, route_id, origin, destination, price_class_code, valid_from). Fase 7.2: vigencia `[valid_from, valid_to)` en fechas de la empresa, sin solapamientos entre tarifas activas de la misma clave (ruta, par, servicio y clase; `EXCLUDE USING gist` con `daterange`). El monto, la clave y el inicio no cambian (privilegios por columna): un cambio de precio es otra tarifa y la anterior termina ese día; una anulada no cambia (trigger). Sin DELETE. `channel_kind?` (precio por canal) se agrega con la venta (Fase 8; F7-Q1).

### schedules
`route_id`, `recurrence text` (RRULE validada), `departure_local_time time`, `timezone`, `default_vehicle_id?`, `default_layout_version_id?`, `service_mode enum SHARED|PRIVATE`, `valid_from`, `valid_to?`, `status`. Fase 7.3b: `code` único por empresa; `recurrence` solo `FREQ=DAILY` o `FREQ=WEEKLY;BYDAY=…` (CHECK; F7-Q2); `departure_local_time` como texto `HH:MM` en la zona copiada de la empresa al crearla; vigencia `[valid_from, valid_to)`; `excluded_dates date[]` (hasta 100); `generated_until` y `last_generated_at`; `archived_at` en vez de `status`. Código, ruta, zona y modo no cambian; sin DELETE. Genera viajes SCHEDULED hasta 60 días: `trips.schedule_id` y `trips.departure_date` (fecha local), con UNIQUE (schedule_id, departure_date) e inmutables.

### trips
`code`, `route_id`, `schedule_id?`, `departure_kind enum SCHEDULED|ON_DEMAND`, `service_mode enum SHARED|PRIVATE`, `vehicle_id?`, `layout_version_id?` (obligatorio antes de vender), `status enum PLANNED|OPEN_FOR_SALE|CONFIRMED|BOARDING|DEPARTED|ARRIVED|CLOSED|CANCELLED`, `min_passengers?`, `confirmation_deadline?`, `planned_departure_at`, `actual_departure_at?`, `planned_arrival_at?`, `actual_arrival_at?`, `cancel_reason?`. Fase 7.3a: `code` único por empresa (`RUTA-AAMMDD-HHMM`, con `-2`… si se repite con un cancelado); `opened_at`/`opened_by_kind`/`opened_by_id` y `cancelled_at`/`cancelled_by_kind`/`cancelled_by_id` (autor de abrir y cancelar). Estados de la Fase 7: PLANNED ⇄ OPEN_FOR_SALE (sin ocupación) y → CANCELLED (con motivo, definitivo), por trigger; desde la apertura, la unidad, el plano, las horas y el mínimo quedan fijos. Un vehículo no está en dos viajes no cancelados con horarios `[salida, llegada)` que se solapan (`EXCLUDE USING gist` con `tstzrange`); una ruta no sale dos veces a la misma hora (UNIQUE parcial sin cancelados). Solo `SHARED` (CHECK; los privados, Fase 8). Los `actual_*` llegan con el embarque (Fase 8).

### trip_stops
`trip_id`, `seq int`, `location_id`, `planned_arrival_at?`, `planned_departure_at?`, `actual_arrival_at?`, `actual_departure_at?`, `allows_boarding`, `allows_alighting`. UNIQUE (trip_id, seq). Copiadas de la ruta al crear el viaje. Fase 7.3a: solo cambian sus horas planificadas, y solo con el viaje PLANNED (trigger); los `actual_*` llegan con el embarque (Fase 8). Fase 8.5: `actual_arrival_at` y `actual_departure_at`, una vez y en orden, con el viaje a la venta o en viaje (trigger `trip_stops_guard`); estados OPEN_FOR_SALE → DEPARTED (sale de la primera) → ARRIVED (llega a la última).

### trip_resources
`trip_id`, `layout_element_id`, `parent_trip_resource_id?`, `code`, `kind`, `zone_code`, `price_class_code`, `capacity int`, `is_sellable bool`, `sellable_as_unit bool` (camarote que se vende completo). UNIQUE (trip_id, code). Fase 7.3a: materializados de la versión del plano con `deriveInventory` al fijar la unidad y el plano; se reemplazan (DELETE + INSERT) solo con el viaje PLANNED.

### trip_capacity_pools / trip_pool_segment_usage / pool_allocations
- **trip_capacity_pools:** `trip_id`, `scope enum ZONE|VEHICLE`, `zone_code?` (NULL cuando `scope = VEHICLE`: aforo total de la unidad, que consume toda venta de pasajero), `dimension`, `capacity numeric(14,3)`. Unicidad (Fase 7.3a): dos índices parciales, (trip_id, zone_code, dimension) para `ZONE` y (trip_id) para `VEHICLE` (equivale a `NULLS NOT DISTINCT`, que Prisma no representa). Filas de `trip_pool_segment_usage` materializadas al abrir la venta y borradas, sin ocupación, al volver a PLANNED; un trigger diferido exige una por pool y tramo con el viaje a la venta y ninguna con el viaje planificado.
- **trip_pool_segment_usage:** PK (`pool_id`, `segment_seq`), `capacity`, `used`, `CHECK (used BETWEEN 0 AND capacity)`.
- **pool_allocations:** `pool_id`, `stop_range int4range`, `quantity numeric(14,3)`, `status enum HELD|CONFIRMED|RELEASED`, `hold_expires_at?`, `holder_type enum BOOKING_ITEM|TRANSFER|CARGO_ASSIGNMENT|BLOCK`, `holder_id`. Fase 7.4: `created_at`, `released_at` (con RELEASED); cantidad > 0; HELD con vencimiento; liberada definitiva y solo en un viaje a la venta, dentro de sus tramos (trigger `allocations_guard`). La reconciliación compara su suma por tramo con `used`.
- **trip_blocks** (Fase 7.4, F7-Q5): bloqueo operativo, titular `BLOCK` de sus asignaciones: `trip_id`, `reason enum CREW|MAINTENANCE|COURTESY|OTHER`, `note?`, `from_seq`, `to_seq`, `expires_at?` (sus asignaciones son retenciones), `created_by_kind/id`, `released_at?`, `released_by_kind/id?`. Sin DELETE.

### resource_allocations
`trip_id`, `trip_resource_id`, `stop_range int4range`, `status enum HELD|CONFIRMED|RELEASED`, `hold_expires_at?`, `holder_type enum BOOKING_ITEM|CARGO_ASSIGNMENT|BLOCK`, `holder_id`. **`EXCLUDE USING gist (trip_resource_id WITH =, stop_range WITH &&) WHERE (status <> 'RELEASED')`** (SQL de migración, requiere `btree_gist`). Fase 7.4: `created_at`, `released_at`; FK (trip_id, trip_resource_id) a `trip_resources` (el recurso es del viaje); solo recursos vendibles (un camarote con camas se ocupa por sus camas), en un viaje a la venta y dentro de sus tramos; transiciones HELD → CONFIRMED | RELEASED y CONFIRMED → RELEASED; liberada definitiva. `yebo_app` solo cambia `status` y `released_at`.

### trip_vehicle_changes / trip_incidents
- **trip_vehicle_changes:** `from_vehicle_id?`, `to_vehicle_id`, `from_layout_version_id?`, `to_layout_version_id`, `mapping jsonb`, `conflicts jsonb`, `reason`, `approved_by_membership_id`.
- **trip_incidents:** `type → catálogo`, `description`, `occurred_at`, `stop_seq?`, `reported_by`, `offline_client_id?`.

## 6. Clientes y datos personales

### customers
`party_kind enum PERSON|COMPANY`, `full_name`, `doc_type?` (catálogo SUNAT 06 de tipos de documento), `doc_number? enc`, `doc_number_bidx?`, `email? enc`, `email_bidx?`, `phone? enc`, `phone_bidx?`, `address? enc`, `birth_date?` (solo si una norma lo exige), `nationality?`, `anonymized_at?`. UNIQUE parcial (tenant_id, doc_type, doc_number_bidx) WHERE doc_number_bidx IS NOT NULL.

**Implementado en la Fase 8.1** (personas; `party_kind` y la dirección llegan cuando se vendan servicios a empresas): `given_names`, `last_names`, `doc_type enum DNI|CE|PASSPORT|CPP|BIRTH_CERT`, `doc_number_ciphertext bytea` + `doc_number_bidx bytea` (HMAC-SHA256 por empresa y campo, clave `BLIND_INDEX_KEY`), `nationality` (ISO 3166-1 alfa-2), `sex enum FEMALE|MALE`, `birth_date?`, `phone_ciphertext?` + `phone_bidx?`, `emergency_phone_ciphertext?`, `email_ciphertext?` + `email_bidx?`, `key_version`, `created_by_kind/id`. UNIQUE (tenant_id, doc_type, doc_number_bidx). Sin DELETE. Ver [phase-8-plan](../development/phase-8-plan.md) (8.1).

### 🌐 data_processing_purpose_catalog / data_processing_purposes / consent_records / data_retention_policies / data_subject_requests / personal_data_access_logs
- **purposes:** `code`, `description`, `legal_basis enum CONTRACT|LEGAL_OBLIGATION|CONSENT|LEGITIMATE_INTEREST`, `data_categories text[]`, `active`.
- **consent_records:** `customer_id`, `purpose_id`, `granted bool`, `text_version`, `channel`, `captured_by_membership_id?`, `granted_at`, `revoked_at?`.
- **retention_policies:** `data_category`, `retention_days`, `action enum ANONYMIZE|DELETE`, `legal_hold_reason?`.
- **subject_requests:** `customer_id?`, `requester_name`, `type enum ACCESS|RECTIFICATION|CANCELLATION|OPPOSITION`, `status`, `received_at`, `due_at`, `resolution`, `evidence_asset_ids uuid[]`.
- **access_logs:** `membership_id`, `customer_id`, `field`, `purpose`, `accessed_at`. Append-only, particionada.
- **Fase 8.1:** `data_processing_purposes` es global (catálogo de YEBO con base legal, `sensitive` y el texto de consentimiento con su versión); `consent_records` (`purpose_code`, `text_version`, `channel`, `written_acceptance`, `granted_by_*`, `revoked_at`/`revoked_by_*`; uno vigente por cliente y finalidad; solo se revoca, por trigger) y `personal_data_access_logs` (`field enum DOC_NUMBER|PHONE|EMERGENCY_PHONE|EMAIL|CARE` (CARE: lista de atención, 8.5), `purpose enum SALE|BOARDING|MANIFEST|CUSTOMER_SERVICE|DATA_REQUEST`, `actor_kind/id`; solo INSERT y SELECT, y un trigger que impide UPDATE y DELETE incluso al dueño; aún sin partición). Retención y ARCO: más adelante.

## 7. Ventas, pagos, caja e impuestos

### tax_categories / tax_rules (por validar con contador, S5)
- **tax_categories:** `code`, `name`, `sunat_affectation_code` (catálogo 07), `rate numeric(6,4)`, `is_active`. Datos del tenant; ninguna tasa en código.
- **tax_rules:** `concept enum PASSENGER_FARE|PARCEL|CARGO|VEHICLE_TRANSPORT|LUGGAGE_EXCESS|OTHER`, `modality?`, `origin_tax_zone?`, `destination_tax_zone?`, `tax_category_id`, `price_includes_tax bool`, `valid_from`, `valid_to?`, `priority int`, `legal_reference text?`.

### sales
`code`, `channel_id`, `agency_id?`, `branch_id?`, `seller_membership_id?`, `customer_id?`, `buyer_snapshot snap` (doc, nombre y dirección para comprobante), `currency`, `subtotal`, `tax_total`, `total`, `paid_total`, `refunded_total`, `balance` (columnas mantenidas transaccionalmente + verificación en tests), `status enum OPEN|CONFIRMED|CANCELLED`, `idempotency_key?`. UNIQUE (tenant_id, idempotency_key).

> **Fase 8.3 (implementado):** `code` (8 caracteres sin 0, O, 1 ni I; UNIQUE por empresa), `channel_id`, `status` (en la 8.3 nace CONFIRMED con el pago completo; CHECK `paid_total = total`), `currency` (PEN), `subtotal`, `discount_total`, `total` (= subtotal − descuentos), `paid_total`, `created_by_kind/id`. Sin `tax_total`, comprador ni sucursal todavía (impuestos por validar, S5; comprobante con la Fase 11). La idempotencia va en `idempotency_keys` (operación `bookings.confirm`). Trigger `sales_guard`: los montos no cambian; solo el estado (OPEN → CONFIRMED | CANCELLED, CONFIRMED → CANCELLED); no se borra. La reserva confirmada apunta a su venta (`bookings.sale_id`).

### sale_lines
`sale_id`, `concept`, `description`, `quantity`, `unit_price`, `discount`, `tax_rule_snapshot snap`, `tax_amount`, `line_total`, origen: `booking_item_id? | luggage_charge_id? | shipment_id? | cargo_order_id? | manual_concept_id?` con `CHECK (num_nonnulls(...) = 1)`, `status enum ACTIVE|CANCELLED`.

> **Fase 8.3 (implementado):** `concept` (`PASSENGER_FARE`), `description`, `quantity` (1), `unit_price` (el precio copiado del pasajero), `discount` y `discount_reason` (descuento manual del mostrador con `sales.discount`, F8-Q10: todo descuento con motivo, CHECK), `line_total` = cantidad × precio − descuento, `booking_item_id` (único origen por ahora; CHECK de un solo origen), `status`. Índice único parcial: una línea ACTIVE por pasajero. Trigger `sale_lines_guard`: solo pasa de ACTIVE a CANCELLED. **Fase 8.4:** `replaces_line_id?` (UNIQUE): la línea de un pasajero cambiado conserva el importe de la que reemplaza, ya CANCELLED y de la misma venta (trigger `sale_lines_insert_guard`).

### payments / payment_allocations / refunds
- **payments:** `method enum CASH|CARD|BANK_TRANSFER|WALLET|GATEWAY|CREDIT`, `wallet_brand?` (Yape, Plin), `amount`, `currency`, `status enum PENDING|CONFIRMED|FAILED|REVERSED`, `provider?`, `provider_ref?`, `received_by_membership_id?`, `cash_session_id?`, `idempotency_key`, `received_at`. UNIQUE (tenant_id, idempotency_key) y (tenant_id, provider, provider_ref).
- **payment_allocations:** `payment_id`, `sale_id`, `amount`.
- **refunds:** `sale_id`, `payment_id?`, `amount`, `method`, `reason`, `status enum REQUESTED|APPROVED|PAID|REJECTED`, `policy_snapshot snap`, `approved_by_membership_id?`.

> **Fase 8.3 (implementado):** **payments** con `method` (`sale_payment_method`: CASH, CARD, BANK_TRANSFER, WALLET, GATEWAY; sin CREDIT todavía), `wallet_brand` (solo y siempre en WALLET), `amount > 0`, `reference` (obligatoria salvo en efectivo), `provider` (solo y siempre en GATEWAY), `status` (CONFIRMED | REVERSED), `received_by_kind/id`, `received_at`; sin `cash_session_id` (Fase 11). Índice único parcial `(tenant_id, provider, reference)` de la pasarela: un pago no se registra dos veces. La idempotencia es la de la confirmación. **payment_allocations**: `payment_id`, `sale_id`, `amount > 0`, UNIQUE (pago, venta); no cambia ni se borra. **refunds**: Fase 11. Triggers `payments_guard` (solo CONFIRMED → REVERSED) y `payment_allocations_guard`.

### cash_registers / cash_sessions / cash_movements
- **cash_registers:** `branch_id`, `code`, `name`, `status`.
- **cash_sessions:** `register_id`, `opened_by`, `opened_at`, `opening_amount`, `closed_by?`, `closed_at?`, `expected_amount?`, `counted_amount?`, `difference?`, `count_detail jsonb?`, `status enum OPEN|CLOSED|RECONCILED`. Única sesión abierta por caja (índice parcial).
- **cash_movements:** `session_id`, `direction enum IN|OUT`, `kind enum SALE_PAYMENT|REFUND|EXPENSE|DEPOSIT|ADJUSTMENT|FLOAT`, `method`, `amount`, `payment_id?`, `refund_id?`, `description`, `membership_id`. Append-only.

### commission_accruals / settlements / settlement_lines
- **commission_accruals:** `sale_line_id`, `agency_id`, `rule_snapshot snap`, `amount`, `status enum ACCRUED|SETTLED|REVERSED`.
- **settlements:** `beneficiary_kind enum AGENCY|VEHICLE_OWNER`, `beneficiary_id`, `period_start`, `period_end`, `status enum DRAFT|APPROVED|PAID`, `total`.
- **settlement_lines:** `source_type`, `source_id`, `amount`, `detail jsonb`.

### einvoicing_configs (D2)
`enabled bool`, `adapter_ref text` (p. ej. `yebo-http@1`, validado contra el registro de adaptadores), `environment enum TEST|PRODUCTION`, `base_url text` (https obligatorio, validada contra SSRF: sin IPs privadas ni loopback), `auth_method enum API_KEY_HEADER|BEARER|BASIC|OAUTH2_CLIENT_CREDENTIALS|HMAC`, `credentials_ciphertext bytea enc`, `credentials_key_version int`, `extra_headers_ciphertext bytea? enc`, `endpoints jsonb` (`issue`, `status`, `pdf`, `xml`, `cdr`, `void` con placeholders validados), `timeout_ms int`, `max_retries int`, `status enum NOT_CONFIGURED|PENDING_VALIDATION|VALID|INVALID|DISABLED`, `last_validated_at?`, `last_validation_result jsonb?`. UNIQUE (tenant_id).

### fiscal_document_series
`branch_id?`, `document_type text` (01, 03, 07, 08), `series text` (`^[FB][A-Z0-9]{3}$`), `concepts text[]`, `channel_kinds text[]?`, `numbering_mode enum LOCAL|PROVIDER`, `next_number bigint?`, `is_active`. UNIQUE (tenant_id, document_type, series).

### fiscal_documents
`sale_id`, `series_id`, `contract_version text`, `adapter_ref text` (con los que se emitió; las operaciones posteriores usan el mismo adaptador), `document_type`, `series`, `number bigint?`, `related_document_id?` (nota de crédito → original), `status enum PENDING|PROCESSING|ACCEPTED|REJECTED|ERROR|VOIDED`, `acceptance_status?` (código y descripción SUNAT), `observations jsonb?`, `issue_date date`, `currency`, `totals snap`, `customer_snapshot snap`, `external_id?`, `idempotency_key UNIQUE (tenant)`, `issued_at?`, `voided_at?`, `void_reason?`. UNIQUE (tenant_id, document_type, series, number) WHERE number IS NOT NULL. Un comprobante no anulado por venta y tipo (índice parcial).

### fiscal_document_lines
Copia de líneas fiscales (código, descripción, cantidad, valor unitario, afectación, IGV, total).

### fiscal_document_attempts
`fiscal_document_id`, `operation enum ISSUE|STATUS|VOID|FILE`, `attempt int`, `request_redacted jsonb`, `response_redacted jsonb`, `http_status?`, `error_code?`, `duration_ms`, `occurred_at`. Append-only y con tamaño limitado.

### fiscal_document_files
`fiscal_document_id`, `kind enum PDF|XML|CDR`, `file_asset_id`, `checksum`, `fetched_at`, `source enum PROVIDER`. UNIQUE (fiscal_document_id, kind).

## 8. Pasajeros

### bookings
`code`, `sale_id?`, `channel_id`, `agency_id?`, `contact_snapshot snap`, `status enum HOLD|CONFIRMED|CANCELLED|EXPIRED`, `hold_expires_at?`, `idempotency_key?`.

> **Fase 8.2 (implementado):** `code` (8 caracteres sin 0, O, 1 ni I; UNIQUE por empresa), `channel_id`, `status`, `hold_expires_at` (obligatorio en HOLD), `currency` (PEN), `total_amount`, `created_by_kind/id`, `expired_at?`, `cancelled_at?`, `cancelled_by_kind/id?`, `cancel_reason?`. La agencia sale del canal; la venta (`sale_id`) y el contacto llegan con el pago (8.3). La idempotencia va en `idempotency_keys`. Trigger `bookings_guard`: HOLD → EXPIRED | CANCELLED | CONFIRMED y CONFIRMED → CANCELLED; lo demás no cambia; no se borra. **Fase 8.3:** `sale_id`, `confirmed_at` y `confirmed_by_kind/id` (los cuatro juntos, CHECK `bookings_confirmed`), que `bookings_guard` deja poner una sola vez, al pasar de HOLD a CONFIRMED. **Fase 8.4:** `replaces_booking_id?` (la reserva de la que nace por un cambio; trigger `bookings_insert_guard`: nace CONFIRMED, con la misma venta y canal).

### booking_items
`booking_id`, `trip_id`, `origin_seq int`, `destination_seq int` (`CHECK origin_seq < destination_seq`), `customer_id?`, `passenger_snapshot snap` (nombre, documento, nacionalidad, menor de edad), `price_class_code`, `fare_snapshot snap`, `amount`, `status enum HELD|CONFIRMED|CANCELLED|EXPIRED`.

> **Fase 8.2 (implementado):** la copia del pasajero va en columnas, no en `snap`: nombres, apellidos, tipo de documento, `doc_number_ciphertext` (cifrado, AAD `booking_items.doc_number:{id}`), nacionalidad, sexo, `birth_date?` y `age` (a la fecha del viaje). `customer_id` obligatorio (F8-Q4). Lugar: `resource_code` o `zone_code` (uno de los dos). Tarifa: `fare_id`, `fare_amount` (copiado), `infant_amount` y `amount` = suma. Menor (F8-Q13): `companion_relationship`, `companion_name?` y la autorización de viaje (`authorization_kind`, `_number`, `_issuer`, `_date`) cuando no viaja con su padre o su madre (CHECK). Gestante (F8-Q12): `care_ciphertext` (cifrado) con `care_consent_id` (consentimiento escrito vigente, por trigger). Solo cambia `status`. Es el titular (`BOOKING_ITEM`) de sus asignaciones. **Fase 8.4:** al cerrar la transacción, un pasajero CANCELLED no conserva boleto vigente, línea activa ni lugar (trigger diferido `booking_items_cancelled_check`).

### booking_item_infants (Fase 8.2)
Infante en brazos (F8-Q11): `booking_item_id` (UNIQUE: uno por pasajero), `customer_id`, la misma copia de datos con el documento cifrado, `age` (0 a 4) y `relationship`. Solo con un adulto retenido (trigger); no cambia. Cuenta en el aforo de la unidad.

### tickets
`booking_item_id`, `code`, `status enum ISSUED|CHECKED_IN|BOARDED|COMPLETED|NO_SHOW|CANCELLED|REFUNDED|EXCHANGED`, `qr_payload_version`, `qr_signature`, `issued_at`, `replaced_by_ticket_id?`. Índice único parcial: 1 ticket vigente por `booking_item_id`.

> **Fase 8.3 (implementado):** `code` (10 caracteres sin 0, O, 1 ni I; UNIQUE por empresa), `status` (nace ISSUED), `signing_key_id` (la clave vigente de la empresa), `qr_payload_version` (1), `qr_signature` (64 bytes, Ed25519), `issued_at`, `issued_by_kind/id`. El QR (`YB1.<carga>.<firma>`) se rearma con los datos del boleto y su firma. Índice único parcial `tickets_one_current_per_item`: un boleto vigente (ni CANCELLED, ni REFUNDED, ni EXCHANGED) por pasajero. Trigger `tickets_guard`: nace ISSUED, de un pasajero CONFIRMED y con la clave ACTIVE; después solo cambia su estado; no se borra. **Fase 8.4:** `replaced_by_ticket_id?` (UNIQUE; solo y siempre en EXCHANGED, del mismo pasajero y venta), `closed_at?`, `closed_by_kind/id?` y `close_reason?` (los cuatro juntos, en CANCELLED, REFUNDED o EXCHANGED); de ISSUED solo pasa a CANCELLED o EXCHANGED, con su pasajero ya anulado.

### ticket_signing_keys (Fase 8.3)
Clave Ed25519 de la empresa para los QR (ADR-011): `public_key` (SPKI DER, 44 bytes; se publica para verificar sin conexión), `private_key_ciphertext` (PKCS#8 cifrado con AES-256-GCM, AAD `ticket_signing_keys.private_key:{id}`), `key_version`, `status` (ACTIVE | RETIRED), `retired_at`. Índice único parcial: una ACTIVE por empresa; se crea al emitir el primer boleto. Trigger `ticket_signing_keys_guard`: solo se retira, una vez; no se borra. `yebo_backoffice` no la ve.

### ticket_links (Fase 8.6b)
Enlace público del boleto (P27): `ticket_id`, `token_hash` (SHA-256 del token de 256 bits; UNIQUE por empresa), `token_ciphertext` (el token cifrado con AES-256-GCM, ligado a su fila), `key_version`, `created_by_kind/id`, `revoked_at?`, `revoked_by_kind/id?`. Se crea al pedirlo. Índice único parcial `ticket_links_one_active`: uno vigente por boleto. Trigger `ticket_links_guard`: solo se revoca, una vez; no se borra. El vencimiento (30 días después de la llegada programada) se calcula al abrirlo. `yebo_backoffice` no la ve.

### luggage_charges
`ticket_id`, `pieces`, `weight_kg`, `excess_weight_kg`, `amount`, `label_codes text[]`.

### boarding_records
`ticket_id`, `trip_stop_seq`, `event enum BOARDED|ALIGHTED|NO_SHOW|DENIED`, `device_id?`, `membership_id`, `occurred_at`, `offline_client_id?`, `synced_at?`. UNIQUE (device_id, offline_client_id).

> **Fase 8.5 (implementado, en línea):** `seq` (identidad, orden del historial), `trip_id`, `ticket_id`, `stop_seq` (la parada de subida del boleto), `event` (BOARDED, UNBOARDED, DENIED, NO_SHOW; ALIGHTED no todavía), `method` (QR o MANUAL, solo y siempre en BOARDED), `reason` (en DENIED y UNBOARDED), equipaje en BOARDED (`luggage_pieces`, `luggage_weight_kg?`, sin cobro: P10), `recorded_by_kind/id`, `occurred_at`. Solo se agrega (trigger, también contra el dueño). El estado del boleto y su último registro se corresponden (trigger diferido y `tickets_guard`). Dispositivo y sincronización sin conexión: Fase 14. `REINSTATED`: devuelve a ISSUED al no presentado cuando se revierte la salida.

### trip_stop_events (Fase 8.5)
Historial de horas reales: `seq` (identidad), `trip_id`, `stop_seq`, `event` (ARRIVED, DEPARTED, ARRIVAL_REVERTED, DEPARTURE_REVERTED), `reason?` (solo y siempre al revertir), `recorded_by_kind/id`, `occurred_at`. Solo se agrega. Una hora real solo se quita si es la última del viaje y con su registro (trigger `trip_stops_guard`).

## 9. Encomiendas

### rate_tables / rate_table_versions / rate_rules
- **rate_tables:** `name`, `service enum PARCEL|CARGO|VEHICLE_TRANSPORT`, `modality?`, `status`.
- **rate_table_versions:** `version`, `status DRAFT|PUBLISHED|ARCHIVED`, `currency`, `charge_basis enum WEIGHT|VOLUME|GREATER_OF|PER_PACKAGE|FIXED|FORMULA`, `volumetric_factor numeric?` (cm³/kg, configurable, D14), `formula_ast jsonb?` (DSL validado sin `eval`, Fase 9), `rounding jsonb`, `valid_from`. Inmutable al publicarse.
- **rate_rules:** `origin_location_id?`, `destination_location_id?`, `route_id?`, `goods_category_id?`, `weight_from?`, `weight_to?`, `volume_from?`, `volume_to?`, `price_per_kg?`, `price_per_m3?`, `price_per_package?`, `fixed_price?`, `min_charge?`, `surcharges jsonb`, `priority`.

> **Fase 9.1 (implementado, encomiendas):** `goods_categories` (`code` único que no cambia, `name`, `accepted`, `archived_at?`). `rate_tables` (`name` único, `service` = PARCEL, `archived_at?`). `rate_table_versions` (`version`, `revision`, `status` DRAFT|PUBLISHED|CANCELLED, `charge_basis` WEIGHT|VOLUME|GREATER_OF|SUM|PER_PACKAGE|FIXED, `volumetric_factor?` solo y siempre con GREATER_OF, `weight_step`, `volume_step`, `amount_step`, `min_charge?`, `valid_from?`, `published_at?`, `cancelled_at?`): un borrador por tarifario (índice único parcial); publicada no cambia (trigger) y solo se anula. `rate_rules` (`seq`, par `origin`/`destination` o ninguno, `goods_category_id?`, `range_from`, `range_to?`, los precios de la forma de cobro, `min_charge?`): sin rangos cruzados por clave (EXCLUDE), solo cambian en borrador (trigger). Sin `modality`, `route_id`, `surcharges`, `priority` ni `formula_ast`.

### shipments
`code` (público de seguimiento, no secuencial adivinable: prefijo + aleatorio con dígito verificador), `origin_branch_id`, `destination_branch_id`, `sale_id?`, `quote_id`, `status enum RECEIVED|IN_WAREHOUSE|IN_TRANSIT|ARRIVED|READY_FOR_PICKUP|OUT_FOR_DELIVERY|DELIVERED|RETURNED|CANCELLED|INCIDENT`, `declared_value?`, `description`, `observations`, `require_pin_snapshot bool NOT NULL`, `estimated_arrival_at?`, `current_warehouse_id?` (caché del último evento).

### shipment_parties
`shipment_id`, `role enum SENDER|RECIPIENT`, `customer_id?`, `snapshot snap enc` (nombre, documento y contacto). UNIQUE (shipment_id, role).

### shipment_packages
`shipment_id`, `code UNIQUE (tenant)`, `seq`, `description`, `weight_kg`, `length_cm`, `width_cm`, `height_cm`, `volume_m3` (calculado), `volumetric_weight_kg` (calculado con el factor del snapshot), `goods_category_id?`, `photo_asset_ids uuid[]`, `status`, `current_warehouse_id?`.

### shipment_quotes
`rate_table_version_id`, `inputs snap`, `breakdown snap`, `total`, `currency`, `computed_at`. Inmutable.

### shipment_delivery_secrets
`shipment_id`, `pin_hash text` (Argon2id sobre HMAC con pepper), `pepper_version int`, `status enum ACTIVE|LOCKED|REPLACED|CONSUMED`, `failed_attempts int`, `locked_at?`, `set_by_membership_id`. Índice único parcial: 1 `ACTIVE|LOCKED` por envío.

### delivery_pin_attempts
`shipment_id`, `secret_id`, `membership_id`, `device_id?`, `ip?`, `success bool`, `occurred_at`. Append-only.

### delivery_pin_resets
`shipment_id`, `old_secret_id`, `new_secret_id`, `requested_reason`, `identity_evidence_asset_ids uuid[]`, `approved_by_membership_id`, `occurred_at`.

### exceptional_delivery_authorizations
`shipment_id`, `requested_by_membership_id`, `reason_code`, `reason_detail`, `recipient_verification snap enc`, `approval_level int` (1 o 2), `approver_membership_id`, `approver_user_id`, `approved_at`, `expires_at` (15 min), `consumed_at?`, `device_id?`. Append-only. CHECK: aprobador ≠ solicitante; único (`shipment_id`, `approval_level`) por solicitud.

### delivery_confirmations
`shipment_id UNIQUE`, `method enum PIN|STANDARD|EXCEPTIONAL`, `receiver_snapshot snap enc`, `relationship?`, `evidence_asset_ids uuid[]`, `signature_asset_id?`, `membership_id`, `branch_id`, `delivered_at`.

> **Fase 9.2 (implementado, recepción):** `shipments` (`code` de 10 con verificador, `channel_id`, sucursales, `status`, `payment_mode` ORIGIN|DESTINATION, `total`, `package_count`, `description`, `observations?`, `declared_value?`, `declaration_version`, `require_pin_snapshot`, quién y `received_at`). Sin `sale_id`: la venta se halla por `sale_lines.shipment_id`. `shipment_parties` (`role`, `doc_type` con RUC, `given_names`, `last_names?` nulo con RUC, documento y teléfono cifrados, `doc_number_bidx`, `key_version`); sin `customer_id`. `shipment_packages` (`seq`, `description?`, `weight_kg`, medidas o ninguna, `goods_category_id?`); el código se deriva. `shipment_quotes` (una por envío). `shipment_delivery_secrets` (una ACTIVE o LOCKED por envío; `pin_hash` sin SELECT para `yebo_app` hasta la 9.4). `sale_lines.concept` = PARCEL_FREIGHT; `tenant_settings.allow_pay_at_destination`; `personal_data_access_logs.shipment_party_id` (o `customer_id`, uno de los dos). `idempotency_keys.request_hash` de una recepción es un HMAC con el *pepper*.

### shipment_transfers / shipment_transfer_items
- **transfers:** `code`, `origin_warehouse_id`, `destination_warehouse_id`, `trip_id?`, `vehicle_id?`, `status enum DRAFT|READY|DISPATCHED|IN_TRANSIT|RECEIVED|PARTIALLY_RECEIVED|INCIDENT|CANCELLED`, `dispatched_by?`, `dispatched_at?`, `received_by?`, `received_at?`, `observations`.
- **items:** `transfer_id`, `package_id`, `dispatch_scan_at?`, `receipt_status enum PENDING|RECEIVED|MISSING|DAMAGED|EXTRA`, `receipt_scan_at?`, `notes`. Índice único parcial: un paquete en un solo traslado abierto.

> **Fase 9.3 (implementado):** `warehouses` (`code`, `name`, `kind`, `branch_id` o `location_id`, `archived_at?`); sin `warehouse_bins` (F9-Q7). `shipment_transfers` (sin `DISPATCHED`: al despachar, IN_TRANSIT; `trip_id`, `from_seq`, `to_seq` y `zone_code`, o `carrier`; quién despachó y cerró; `cancel_reason`); sin `vehicle_id`. `shipment_transfer_items` (`status` PENDING|RECEIVED|DAMAGED|MISSING|LOST|EXTRA|FOUND|CANCELLED, `damaged`, `notes`, `received_at`, `closed_at`). `shipment_packages.status` STORED|IN_TRANSIT|MISSING|LOST y `current_warehouse_id`. `shipments.status` se deriva (trigger). `shipment_incidents` (`kind` DAMAGED|MISSING|LOST|EXTRA, `notes`), solo se agrega. Titular TRANSFER en `pool_allocations`. **Fase 9.6c:** un bulto RECEIVED (o EXTRA) se marca dañado una sola vez mientras el traslado está IN_TRANSIT o PARTIALLY_RECEIVED (RECEIVED → DAMAGED, o EXTRA con `damaged`), sin cambiar `received_at` ni `closed_at` (constraint `transfer_items_damaged_later`). **Fase 9.4c:** `shipment_pickup_changes` (`seq` lo fija la base, `from_branch_id`, `to_branch_id`, `reason`, quién y cuándo), solo se agrega; al insertarlo, la base cambia `shipments.destination_branch_id` (a otra sucursal del mismo distrito o de la misma ubicación, activa, de recojo y con agencia; antes de entregar) y recalcula el estado. El destino no cambia de otra forma.

> **Fase 9.4a (implementado):** `delivery_confirmations` (`method` PIN|STANDARD, `relationship` RECIPIENT|AUTHORIZED|KEY_HOLDER, receptor con documento cifrado, `pickup_authorization_id?`, `branch_id`, `notes?`); puede haber más de una por envío, y los bultos llevan `delivery_id`. `delivery_pin_attempts` (`secret_id`, quién, `ip?`, `success`). `shipment_pickup_authorizations`. `shipment_authorizations` y `shipment_approvals` (cuatro ojos, 15 minutos). `delivery_pin_resets`. `tenant_settings.delivery_pin_operator_limit` y `pin_reset_four_eyes`. `package_status` DELIVERED. `yebo_app` ya lee `pin_hash`.

> **Fase 9.4b (implementado):** `shipment_authorizations.kind` EXCEPTIONAL_DELIVERY, con `reason_code` (SENDER_UNREACHABLE|SENDER_CANNOT_ATTEND|OTHER), `required_approvals` (1 o 2) e `ip?`; `shipment_approvals.ip?`. Cubre `exceptional_delivery_authorizations`. `delivery_confirmations.method` EXCEPTIONAL y RETURN, `relationship` SENDER|SENDER_AGENT y `authorization_id?`. `shipment_evidence` (`kind` DOCUMENT|PHOTO|SIGNATURE; de una entrega, una incidencia o un pedido; `file_asset_id` único, SHIPMENT_EVIDENCE privado). `shipment_cancellations` (una por envío). `package_status` RETURNED|CANCELLED; `delivery_secret_status` VOIDED; `pii_field` EVIDENCE; `tenant_settings.uncollected_days`.

### tracking_events
`subject_type enum SHIPMENT|PACKAGE|CARGO_ORDER|CARGO_ITEM`, `shipment_id?`, `package_id?`, `cargo_order_id?`, `cargo_item_id?` (CHECK coherente con `subject_type`), `type → catálogo`, `warehouse_id?`, `location_id?`, `transfer_id?`, `trip_id?`, `visibility enum PUBLIC|INTERNAL`, `public_code?` (mapeo a un texto público controlado), `internal_note?`, `membership_id?`, `occurred_at`, `recorded_at`, `offline_client_id?`. Append-only.

> **Fase 9.5 (implementado, encomiendas):** `shipment_id`, `seq` (orden dentro del envío), `package_id?`, `shipment_status?` o `package_status?` (uno de los dos), `warehouse_id?`, `location_id?`, `occurred_at`. Lo escriben los triggers (`tracking_events_guard` rechaza toda inserción directa).

> **Fase 10.3a (implementado, carga):** tabla aparte, **`cargo_tracking_events`**: `order_id`, `seq` (orden dentro del pedido), `item_id?`, `order_status?` o `loading_event?` (uno de los dos; con `loading_event`, el renglón y el `trip_id`), `location_id?`, `occurred_at`. La escriben los triggers (`cargo_tracking_events_guard` rechaza toda inserción directa); solo se agrega.

## 10. Carga

### cargo_orders / cargo_items / cargo_quotes / cargo_quote_lines
- **cargo_orders:** `code`, `customer_id`, `sender_snapshot snap`, `recipient_snapshot snap`, `origin_location_id`, `destination_location_id`, `status` (ver F6), `special_conditions`, `declared_value?`, `sale_id?`, `approved_quote_id?`.
- **cargo_items:** `order_id`, `kind enum GENERAL|MOTORCYCLE|CAR|PICKUP|TRUCK|TRACTOR|HEAVY_MACHINERY|OVERSIZED`, `category_id?`, `description`, `quantity`, `weight_kg`, `length_cm`, `width_cm`, `height_cm`, `volume_m3`, `vehicle_snapshot snap?` (placa, marca, modelo, VIN), `document_asset_ids`, `photo_asset_ids`.
- **cargo_quotes:** `order_id`, `version`, `status enum DRAFT|SENT|ACCEPTED|EXPIRED|SUPERSEDED|REJECTED`, `valid_until`, `rate_table_version_id?`, `total`, `currency`, `terms`, `accepted_at?`, `accepted_by_snapshot?`.
- **cargo_quote_lines:** detalle con su base de cálculo.

> **Fase 10.1 (implementado):** un solo pedido para la carga y los vehículos (F10-Q1).
> - **cargo_orders:** `code` (alfabeto y verificador de las encomiendas, se muestra `YC-XXXXX-XXXXX`), `channel_id` (mostrador o agencia), `origin_branch_id` / `destination_branch_id` (sucursales que reciben y entregan, en lugares distintos), `item_count`, `description`, `special_conditions?`, `declared_value?`, `status enum REQUESTED|QUOTED|APPROVED|…|CANCELLED` (F6; la 10.1 usa REQUESTED, QUOTED, APPROVED y CANCELLED), `cancel_reason?`, `cancelled_by_kind/id?`, `cancelled_at?`, `created_by_kind/id`, `requested_at`. Sin `customer_id`, `sale_id` ni `approved_quote_id` (la aceptada se busca por su estado; la venta llega en la 10.2).
> - **cargo_order_parties:** remitente y consignatario como `shipment_parties` (F10-Q8): documento y teléfono cifrados (AAD `cargo_order_parties.<columna>:<id>`) con índice ciego del documento.
> - **cargo_items:** `seq`, `kind` (como arriba), `goods_category_id?` (solo carga), `description`, `quantity` (vehículos: 1), `unit_weight_kg` (por unidad), `length_cm/width_cm/height_cm` (obligatorias salvo en la carga general), `price_class_code?` (clase de la tarifa del vehículo), `plate`, `brand`, `model`, `color`, `vin?`, `ownership_card?` (F10-Q9; columnas en vez de `vehicle_snapshot`). Sin `volume_m3` (se calcula). Fotos y documentos: en la 10.3.
> - **cargo_quotes:** `version` consecutiva, `status enum SENT|ACCEPTED|SUPERSEDED|REJECTED|CANCELLED` (sin `DRAFT`: el borrador es la vista previa; `EXPIRED` se calcula con `valid_until`), `rate_table_version_id?`, `route_id?`, `pricing jsonb` (desglose congelado: líneas del tarifario y tarifas de los vehículos; reemplaza a `cargo_quote_lines`), `computed_total`, `total` y `override_reason?` (F10-Q4), `valid_until`, `terms?` (copia de los de la empresa), quién la emitió, quién la aceptó (`accepted_via`, documento cifrado con índice ciego, nombres, quién lo anotó) y el cierre (`closed_at`, `close_reason?`). Sin `currency` (soles). Un índice único deja una sola enviada por pedido, y otro una sola aceptada.
> - **tenant_settings:** `cargo_quote_valid_days?` (1 a 90, sin valor por defecto) y `cargo_quote_terms?`. **rate_tables:** `service` PARCEL o CARGO; **rate_table_versions:** `linear_step`; **rate_rules:** `price_per_linear_m` (`LINEAR`, solo en los de carga).

> **Fase 10.2a (implementado, contratación, F10-Q7):** **cargo_orders:** `payment_mode?` (`shipment_payment_mode` ORIGIN|DESTINATION), `contracted_at?`, `contracted_by_kind/id?`: se escriben una sola vez, al pasar de APPROVED a CONTRACTED (CHECK `cargo_orders_contract` y guardián). Sin `sale_id` ni `approved_quote_id`: la venta se halla por `sale_lines.cargo_order_id` y la cotización por su estado. **sale_lines:** `concept` CARGO_FREIGHT con `cargo_order_id` (uno de los tres orígenes, CHECK `sale_lines_origin`), por el total de la cotización aceptada, cantidad 1 y sin descuento, solo de un pedido CONTRACTED con pago en origen (`sale_lines_insert_guard`); una sola línea activa por pedido. Comprobación diferida (`cargo_order_complete_check`, también al insertar o anular la línea): un pedido contratado tiene su cotización aceptada y, con pago en origen, exactamente una línea activa; con pago en destino, ninguna hasta la 10.3. **tenant_settings:** `cargo_allow_pay_at_destination` (falso por defecto).

### cargo_assignments
`cargo_item_id`, `trip_id`, `origin_seq`, `destination_seq`, `zone_code`, `compatibility_check snap`, `manual_approval_membership_id?`, `status enum PLANNED|CONFIRMED|LOADED|UNLOADED|CANCELLED`.

> **Fase 10.2b (implementado, asignación, F10-Q10 y F10-Q11):** `order_id` + `item_id` (clave compuesta al renglón de ese pedido), `trip_id`, `from_seq` / `to_seq` (el tramo del pedido en el viaje), `zone_code`, `slot_codes text[]` (un espacio por unidad, o ninguno si la zona no los tiene), `needs_approval`, `fit jsonb` (compatibilidad y ocupación calculadas al asignar; reemplaza a `compatibility_check`), `status enum PLANNED|CONFIRMED|REJECTED|RELEASED` (LOADED y UNLOADED llegan con la 10.3), quién la pidió (`created_by_kind/id`), la decisión (`decided_at`, `decided_by_kind/id`, `decision_reason` solo al rechazar; reemplaza a `manual_approval_membership_id`; nunca quien la pidió) y la liberación (`released_at`, `released_by_kind/id`, `release_reason`). Ocupa con titular `CARGO_ASSIGNMENT` mientras está PLANNED o CONFIRMED; una sola activa por renglón. **cargo_orders:** CONTRACTED ↔ SCHEDULED según tengan viaje todos sus renglones. **cargo_items:** índice único `(tenant_id, order_id, id)` para la clave compuesta.

### loading_operations / loading_operation_items
- **loading_operations:** `trip_id`, `stop_seq`, `kind enum LOAD|UNLOAD|BOARD|DISEMBARK`, `membership_id`, `started_at`, `completed_at?`, `notes`.
- **items:** `operation_id`, `cargo_item_id? | package_id?`, `quantity`, `condition_notes`, `photo_asset_ids`.

> **Fase 10.3a (implementado, carga):** en su lugar, **`cargo_loadings`**: `assignment_id`, `order_id`, `trip_id`, `seq` (orden dentro de la asignación, lo fija la base), `stop_seq`, `event enum LOADED|UNLOADED|LOAD_REVERTED`, `notes?` (estado al cargar o descargar; el motivo, obligatorio, al deshacer), `recorded_by_kind/id`, `occurred_at`. Una fila por asignación y evento (todas las unidades del renglón); solo se agrega. Su trigger fija `cargo_assignments.loaded_at` / `unloaded_at`. El embarque de pasajeros ya está en `boarding_records` (8.5) y el de las encomiendas en los traslados (9.3). Las fotos, con la 10.3b.

### cargo_deliveries / cargo_pickup_authorizations / cargo_evidence (Fase 10.3b)

> **Fase 10.3b (implementado, entrega, F10-Q7, F10-Q9 y F10-Q13):** en lugar de `document_asset_ids` / `photo_asset_ids` y de reutilizar las tablas de las encomiendas (que son por envío y bulto, con PIN):
> - **cargo_pickup_authorizations:** `order_id`, la persona que el remitente deja recoger (`doc_type` sin RUC, documento cifrado con AAD `cargo_pickup_authorizations.doc_number:<id>` e índice ciego, `given_names`, `last_names`, `key_version`), quién la anotó y la revocación (`revoked_at`, `revoked_by_kind/id`, las tres o ninguna). Se agrega mientras el pedido no está entregado ni anulado; solo se revoca, una vez; no se borra. Hasta 5 vigentes por pedido (servicio).
> - **cargo_deliveries:** una por pedido (índice único), `relationship` RECIPIENT|AUTHORIZED (con `pickup_authorization_id` si y solo si es AUTHORIZED), quien recoge (documento cifrado con índice ciego, nombres; sin RUC), `branch_id` (la sucursal de destino), `notes?` (3 a 500), `delivered_by_kind/id`, `delivered_at`. Su guardián exige un pedido UNLOADED, la sucursal de destino, el documento del consignatario o de una autorización vigente y, con pago en destino, una línea de venta activa. Solo se agrega.
> - **cargo_evidence:** foto de un renglón al cargarlo (`assignment_id`) o de la entrega (`delivery_id`), exactamente uno; `file_asset_id` único (`file_assets.kind` CARGO_EVIDENCE: JPEG privado de hasta 5 MB). Hasta 8 por asignación o entrega (servicio). Solo se agrega.
> - **cargo_orders:** UNLOADED → DELIVERED (ya no cambia); comprobación diferida `cargo_orders_delivered`: entregado si y solo si tiene su entrega. **sale_lines:** con pago en destino, la línea CARGO_FREIGHT se registra al cobrar, de CONTRACTED a UNLOADED, y es obligatoria para entregar. **tenant_settings:** `cargo_vehicle_photos_on_load` (falso por defecto: un vehículo se carga después de sus 4 fotos).

### cargo_cancellations (Fase 10.3c)

> **Fase 10.3c (implementado, anulación con devolución, F10-Q14):** `order_id` (una por pedido), `reason` (3 a 300), `paid_amount` (lo cobrado al anular: lo de sus líneas de venta activas, lo comprueba el guardián), `refund_amount` (de 0 a lo cobrado, lo decide quien tiene `cargo.refund`; el dinero sale con la caja, Fase 11), `cancelled_by_kind/id`, `cancelled_at`. Solo de un pedido CONTRACTED o SCHEDULED sin renglones cargados; solo se agrega. **cargo_orders:** CONTRACTED o SCHEDULED → CANCELLED; comprobación diferida `cargo_orders_cancellation`: contratado y anulado si y solo si tiene su anulación, y entonces sin línea de venta activa. **personal_data_access_logs:** `cargo_order_party_id` (uno de los tres sujetos).

## 11. Manifiestos, white label, archivos, notificaciones, offline y auditoría

### manifests
`type enum PASSENGER|PARCEL|CARGO|VEHICLE`, `trip_id? | transfer_id?` (exactamente uno), `version int`, `status enum DRAFT|ISSUED|SUPERSEDED`, `content snap`, `template_id?`, `pdf_asset_id?`, `issued_by`, `issued_at`. UNIQUE (tenant_id, type, trip_id, version).

> **Fase 8.5 (implementado, PASSENGER):** `trip_id`, `stop_seq?` (null: todo el viaje), `version` (consecutiva por viaje o parada, trigger; dos índices únicos parciales), `passenger_count`, `content_ciphertext` (el contenido, con los documentos completos, cifrado con AES-256-GCM, AAD `manifests.content:{id}`), `key_version`, `issued_by_kind/id`, `issued_at`. No cambia ni se borra: la última versión es la vigente. Plantilla y PDF: más adelante.

> **Fase 10.3c (implementado, CARGO):** el mismo manifiesto con `type` CARGO para la carga y los vehículos (uno solo, no `CARGO` y `VEHICLE`): `cargo_line_count` (renglones listados; 0 en el de pasajeros, y `passenger_count` 0 en el de carga, CHECK `manifests_version`), versiones consecutivas por viaje o parada y tipo, contenido cifrado con los documentos completos de remitentes y consignatarios.

### site_versions
`version`, `status enum DRAFT|PUBLISHED|ARCHIVED`, `schema_version`, `config jsonb` (tema, fuentes de lista blanca, header, footer, secciones y su orden, contactos, políticas, FAQ, redes; validado con Zod: `SiteConfigSchema` de `@yebo/contracts`), `published_at?`, `published_by_kind?` + `published_by_id?` (membresía o staff con soporte FULL). Fase 5.1: 1 `PUBLISHED` y 1 `DRAFT` por tenant mediante `live_slot` (= estado, o NULL si `ARCHIVED`) con UNIQUE (tenant_id, live_slot); trigger `site_versions_guard` (borrador editable; publicada → solo archivarse; archivada inmutable; sin borrados). Restaurar publica una copia como versión nueva.

### document_templates
`kind enum TICKET|SHIPMENT_LABEL|SHIPMENT_RECEIPT|MANIFEST|CARGO_QUOTE`, `version`, `status`, `config jsonb` (bloques predefinidos y campos visibles; sin HTML libre).

### file_assets
`storage_key UNIQUE`, `bucket`, `original_name`, `mime`, `size_bytes`, `checksum_sha256`, `kind`, `visibility enum PRIVATE|PUBLIC`, `uploaded_by?`, `status enum PENDING|READY|REJECTED|DELETED`. Fase 5.2: sin `bucket` (uno por entorno, `S3_BUCKET`); `kind enum SITE_LOGO|SITE_HERO`, `width`, `height`, `uploaded_by_kind` + `uploaded_by_id`; CHECK: la clave empieza por `tenants/<tenant_id>/`, MIME PNG/JPEG/WebP, ≤ 5 MB y ≤ 8192 px; las imágenes se guardan recodificadas (sin EXIF); el logo tiene además `<storage_key>.favicon.png`.

### notification_templates (🌐 si `tenant_id IS NULL`)
`event_code`, `channel enum EMAIL|IN_APP|WHATSAPP|SMS`, `locale`, `version`, `subject`, `body_html`, `body_text`, `status`. UNIQUE (tenant_id, event_code, channel, locale, version) con `NULLS NOT DISTINCT`.

### notification_preferences
`membership_id? | customer_id?`, `event_code`, `channel`, `enabled`.

### notifications (bandeja in-app)
`membership_id`, `category`, `priority`, `title`, `body`, `link_path`, `read_at?`, `source_event_id?`.

### notification_deliveries (NotificationLog)
`outbox_event_id?`, `template_id`, `channel`, `recipient_hash` + `recipient enc`, `status enum QUEUED|SENDING|SENT|DELIVERED|FAILED|BOUNCED|SUPPRESSED`, `provider`, `provider_message_id?`, `attempts`, `last_error?`, `idempotency_key UNIQUE`, `sent_at?`.

### outbox_events (con `tenant_id` nullable para eventos de plataforma)
`aggregate_type`, `aggregate_id`, `event_type`, `schema_version`, `payload jsonb` (IDs, sin datos personales), `occurred_at`, `published_at?`, `attempts`, `last_error?`. Índice parcial `WHERE published_at IS NULL`.

### processed_events
PK (`consumer`, `event_id`). Idempotencia de consumidores.

### idempotency_keys
`scope`, `key`, `request_hash`, `response_status?`, `response_body jsonb?`, `locked_until?`, `expires_at`. UNIQUE (tenant_id, scope, key).

> **Fase 8.2 (implementado):** `scope`, `key`, `request_hash` (SHA-256 de la petición normalizada) y `resource_id`. Se inserta en la **misma transacción** que el efecto (`INSERT … ON CONFLICT DO NOTHING`): un reintento simultáneo espera a la primera; si esta falla, no queda clave. El reintento con los mismos datos devuelve el recurso; con otros, 422. Sin `response_body` (no se guardan datos personales), sin `locked_until` ni vencimiento: la purga llegará con su job.

### sync_operations
`device_id`, `client_op_id`, `type`, `payload jsonb`, `client_occurred_at`, `status enum RECEIVED|APPLIED|CONFLICT|REJECTED`, `conflict_detail?`, `applied_at?`. UNIQUE (device_id, client_op_id).

### audit_logs (particionada por mes)
`tenant_id?`, `actor_kind enum USER|PLATFORM_USER|SERVICE_ACCOUNT|SYSTEM`, `actor_id?`, `membership_id?`, `action`, `entity_type`, `entity_id?`, `changes jsonb` (redactado), `ip?`, `user_agent?`, `trace_id`, `occurred_at`. Sin `UPDATE` ni `DELETE` para `yebo_app`.
