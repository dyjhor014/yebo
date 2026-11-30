/**
 * Registro de modelos Prisma con columna tenant_id (multitenancy §3–4).
 *
 * - TENANT_SCOPED_MODELS: tablas de tenant. Pasan por las dos barreras: filtro de la extensión Prisma
 *   y RLS forzado. Una prueba unitaria verifica que todo modelo con `tenantId` del esquema esté aquí
 *   (o en la lista de excepciones), y las pruebas de integración verifican RLS en sus tablas.
 * - GLOBAL_MODELS_WITH_TENANT_ID: excepciones explícitas. Tablas globales (multitenancy §4.3) que
 *   referencian a un tenant pero deben leerse SIN contexto de tenant. Sin RLS de tenant y sin acceso
 *   para yebo_app; solo las usa la plataforma (yebo_platform).
 */
export const TENANT_SCOPED_MODELS: ReadonlySet<string> = new Set<string>([
  'TenantMembership',
  'Role',
  'RolePermission',
  'MembershipRole',
  'TenantModuleOverride',
  'Subscription',
  'TenantSetting',
  'TenantService',
  'TenantStatusHistory',
  'TenantOperationOverride',
  'MembershipInvitation',
  'MembershipStatusHistory',
  'UsageDailySnapshot',
  'BillingPeriod',
  'UsagePeriodCalculation',
  'PlatformInvoice',
  'PlatformInvoiceLine',
  'SubscriptionPayment',
  'SupportAccessGrant',
  'SupportHandoff',
  'SupportSession',
  'SupportAccessLog',
  'SiteVersion',
  'FileAsset',
  'Location',
  'Branch',
  'SalesChannel',
  'Agency',
  'MembershipBranchScope',
  'Customer',
  'ConsentRecord',
  'PersonalDataAccessLog',
  'IdempotencyKey',
  'Booking',
  'BookingItem',
  'BookingItemInfant',
  'Sale',
  'SaleLine',
  'Payment',
  'PaymentAllocation',
  'Ticket',
  'TicketLink',
  'TicketSigningKey',
  'BoardingRecord',
  'TripStopEvent',
  'Manifest',
  'VehicleType',
  'Vehicle',
  'VehicleDocument',
  'VehicleLayout',
  'LayoutVersion',
  'LayoutZone',
  'LayoutElement',
  'CapacityRule',
  'VehicleLayoutAssignment',
  'Route',
  'RouteStop',
  'Fare',
  'Trip',
  'TripStop',
  'TripResource',
  'TripCapacityPool',
  'TripPoolSegmentUsage',
  'Schedule',
  'ResourceAllocation',
  'PoolAllocation',
  'TripBlock',
  'TenantEquipmentItem',
  'VehicleEquipment',
  'VehicleInspection',
  'VehicleInspectionItem',
  'VehicleInspectionEvidence',
]);

/**
 * Tablas de tenant que `yebo_app` NO puede leer (Fase 4.6): guardan hashes de credenciales del staff de soporte y
 * solo las usa `yebo_backoffice`. Para ellas, las pruebas de cobertura de RLS exigen permiso denegado en vez de 0 filas.
 */
export const TENANT_TABLES_WITHOUT_APP_READ: ReadonlySet<string> = new Set([
  'support_handoffs',
  'support_sessions',
]);

/** Nombres de tabla de TENANT_SCOPED_MODELS, para las verificaciones sobre el catálogo de PostgreSQL. */
export const TENANT_SCOPED_TABLES: readonly string[] = [
  'tenant_memberships',
  'roles',
  'role_permissions',
  'membership_roles',
  'tenant_module_overrides',
  'subscriptions',
  'tenant_settings',
  'tenant_services',
  'tenant_status_history',
  'tenant_operation_overrides',
  'membership_invitations',
  'membership_status_history',
  'usage_daily_snapshots',
  'billing_periods',
  'usage_period_calculations',
  'platform_invoices',
  'platform_invoice_lines',
  'subscription_payments',
  'support_access_grants',
  'support_handoffs',
  'support_sessions',
  'support_access_logs',
  'site_versions',
  'file_assets',
  'locations',
  'branches',
  'sales_channels',
  'agencies',
  'membership_branch_scopes',
  'vehicle_types',
  'vehicles',
  'vehicle_documents',
  'vehicle_layouts',
  'layout_versions',
  'layout_zones',
  'layout_elements',
  'capacity_rules',
  'vehicle_layout_assignments',
  'routes',
  'route_stops',
  'fares',
  'trips',
  'trip_stops',
  'trip_resources',
  'trip_capacity_pools',
  'trip_pool_segment_usage',
  'schedules',
  'resource_allocations',
  'pool_allocations',
  'trip_blocks',
  'tenant_equipment_items',
  'vehicle_equipment',
  'vehicle_inspections',
  'vehicle_inspection_items',
  'vehicle_inspection_evidence',
  'customers',
  'consent_records',
  'personal_data_access_logs',
  'idempotency_keys',
  'bookings',
  'booking_items',
  'booking_item_infants',
  'sales',
  'sale_lines',
  'payments',
  'payment_allocations',
  'tickets',
  'ticket_links',
  'ticket_signing_keys',
  'boarding_records',
  'trip_stop_events',
  'manifests',
];

/**
 * - tenant_domains: el resolver la consulta para DESCUBRIR el tenant a partir del host (ADR-004).
 * - tenant_sessions: se consulta para validar el token ANTES de abrir el contexto de tenant (ADR-009);
 *   la gestiona identidad con yebo_identity (Fase 3.2).
 * - authorization_codes: se canjea antes de que exista la sesión de empresa (Fase 3.2b); solo yebo_identity.
 * - platform_audit_logs: auditoría del staff de YEBO (Fase 4.1); `tenant_id` indica la empresa afectada. Solo
 *   yebo_backoffice, que no tiene contexto de tenant.
 */
export const GLOBAL_MODELS_WITH_TENANT_ID: ReadonlySet<string> = new Set<string>([
  'TenantDomain',
  'TenantSession',
  'AuthorizationCode',
  'PlatformAuditLog',
]);

/** Nombres de tabla equivalentes, para las verificaciones sobre el catálogo de PostgreSQL. */
export const GLOBAL_TABLES_WITH_TENANT_ID: readonly string[] = [
  'tenant_domains',
  'tenant_sessions',
  'authorization_codes',
  'platform_audit_logs',
];
