/**
 * Catálogo global de permisos (security.md §2) y plantillas de roles de la plataforma.
 *
 * FUENTE ÚNICA en código. La migración `20261110120000_fase3_3_access` siembra exactamente estos valores y
 * una prueba de integración compara la base con este archivo. Fase 3.3 (decisión del 2026-11-10): solo los
 * permisos de lo que existe (gestión de accesos) y la plantilla Administrador. Cada fase añade sus permisos
 * y completa las plantillas (Cajero, Almacenero, Embarque, Contador...) con su propia migración.
 */
export const PERMISSION_CATALOG = {
  'members.read': { module: 'ACCESS', sensitive: false, description: 'Ver los miembros de la empresa' },
  'members.suspend': { module: 'ACCESS', sensitive: true, description: 'Suspender el acceso de un miembro' },
  'members.reactivate': {
    module: 'ACCESS',
    sensitive: true,
    description: 'Reactivar el acceso de un miembro',
  },
  'members.sessions.revoke': {
    module: 'ACCESS',
    sensitive: true,
    description: 'Cerrar las sesiones de un miembro en esta empresa',
  },
  'roles.read': { module: 'ACCESS', sensitive: false, description: 'Ver los roles de la empresa' },
  'roles.assign': { module: 'ACCESS', sensitive: true, description: 'Asignar roles a los miembros' },
  // Fase 4.3b: invitar es USERS_ADD (aumenta el consumo facturable).
  'members.invite': { module: 'ACCESS', sensitive: true, description: 'Invitar personas a la empresa' },
  // Fase 4.5: «Obligaciones con YEBO» (BILLING_SELF).
  'billing.read': {
    module: 'ACCESS',
    sensitive: false,
    description: 'Ver las obligaciones de la empresa con YEBO',
  },
  // Fase 4.6: accesos de soporte de YEBO (ver, aprobar, revocar y exigir aprobación).
  'support.read': {
    module: 'ACCESS',
    sensitive: false,
    description: 'Ver los accesos de soporte de YEBO y su registro',
  },
  'support.manage': {
    module: 'ACCESS',
    sensitive: true,
    description: 'Aprobar o revocar accesos de soporte de YEBO',
  },
  // Fase 5.1: sitio público (white label). Editar no exige el módulo WHITE_LABEL; sin él se publica lo básico (F5-Q4).
  'site.manage': {
    module: 'SITE',
    sensitive: true,
    description: 'Editar y publicar el sitio público de la empresa',
  },
  // Fase 6.1: ubicaciones, sucursales y canales de venta. El ámbito de sucursal de cada persona va con roles.assign.
  'locations.manage': {
    module: 'LOCATIONS',
    sensitive: false,
    description: 'Gestionar ubicaciones, sucursales y canales de venta',
  },
  // Fase 6.2: vehículos, sus tipos y sus documentos (con archivos privados).
  'fleet.manage': {
    module: 'FLEET',
    sensitive: false,
    description: 'Gestionar los vehículos y sus documentos',
  },
  // Fase 6.3: layouts de los vehículos (diseñar, publicar y asignar).
  'layouts.manage': {
    module: 'LAYOUTS',
    sensitive: false,
    description: 'Diseñar, publicar y asignar los layouts de los vehículos',
  },
  // Fase 6.5: agencias externas (F6-Q2). Sus rutas exigen además el módulo AGENCIES, apagado por defecto.
  'agencies.manage': {
    module: 'AGENCIES',
    sensitive: false,
    description: 'Gestionar las agencias externas y sus canales de venta',
  },
  // Fase 7.1: rutas, sus paradas y sus trazas (F7-Q9).
  'routes.manage': {
    module: 'ROUTES',
    sensitive: false,
    description: 'Gestionar las rutas, sus paradas y sus trazas',
  },
  // Fase 7.2: tarifas por par, servicio y clase de precio, con vigencia (F7-Q1).
  'fares.manage': { module: 'FARES', sensitive: false, description: 'Gestionar las tarifas de las rutas' },
  // Fase 7.3: viajes (crear, fijar unidad y plano, abrir a la venta y cancelar son NEW_COMMERCIAL).
  'trips.manage': {
    module: 'TRIPS',
    sensitive: false,
    description: 'Gestionar los viajes y abrirlos a la venta',
  },
  // Fase 7.4: bloqueos operativos de recursos y cupos (F7-Q5).
  'trips.block': {
    module: 'TRIPS',
    sensitive: false,
    description: 'Bloquear y liberar asientos y cupos de un viaje',
  },
  // Fase 7.E1: equipamiento de las unidades e inspecciones preoperacionales (opcionales; EQ-Q9).
  'equipment.manage': {
    module: 'FLEET',
    sensitive: false,
    description: 'Declarar el equipamiento de las unidades y su catálogo propio',
  },
  'inspections.perform': {
    module: 'FLEET',
    sensitive: false,
    description: 'Realizar, completar y rectificar inspecciones preoperacionales',
  },
  'inspections.read': {
    module: 'FLEET',
    sensitive: false,
    description: 'Ver el equipamiento y las inspecciones de las unidades',
  },
  'customers.manage': {
    module: 'CUSTOMERS',
    sensitive: false,
    description:
      'Buscar, registrar y corregir clientes y sus consentimientos (datos personales enmascarados)',
  },
  'customers.pii.read': {
    module: 'CUSTOMERS',
    sensitive: true,
    description:
      'Ver completos el documento, los teléfonos y el correo de un cliente (cada acceso queda registrado)',
  },
  // Fase 8.2: reservas y retenciones (venta de pasajes; las rutas exigen además el módulo PASSENGERS).
  'bookings.manage': {
    module: 'PASSENGERS',
    sensitive: false,
    description: 'Reservar pasajes (retener lugares), ver las reservas y anular sus retenciones',
  },
  'bookings.configure': {
    module: 'PASSENGERS',
    sensitive: false,
    description: 'Configurar la venta de pasajes: tiempo de retención, datos exigidos y cobro del infante',
  },
  // Fase 8.3: descuento manual en el mostrador, con motivo (F8-Q10). Núcleo de ventas (capa L2), no es un módulo.
  'sales.discount': {
    module: 'SALES',
    sensitive: true,
    description: 'Aplicar un descuento manual en una venta del mostrador, con su motivo',
  },
  // Fase 8.4: anular y cambiar boletos pagados, antes de la salida (F8-Q7).
  'tickets.cancel': {
    module: 'PASSENGERS',
    sensitive: true,
    description: 'Anular boletos pagados antes de la salida (libera sus lugares)',
  },
  'tickets.exchange': {
    module: 'PASSENGERS',
    sensitive: false,
    description: 'Cambiar un boleto de viaje, tramo o lugar sin aumento de precio',
  },
  // Fase 8.5: embarque en línea y manifiesto de pasajeros (F8-Q8 y F8-Q9).
  'boarding.manage': {
    module: 'PASSENGERS',
    sensitive: false,
    description: 'Embarcar pasajeros y registrar la llegada y la salida de cada parada',
  },
  'manifests.issue': {
    module: 'PASSENGERS',
    sensitive: true,
    description: 'Emitir y ver manifiestos de pasajeros (con sus documentos completos)',
  },
  // P19: corregir una hora real registrada por error.
  'boarding.correct': {
    module: 'PASSENGERS',
    sensitive: true,
    description: 'Revertir la última llegada o salida de un viaje registrada por error, con su motivo',
  },
  // Fase 9.1: tarifario de encomiendas (F9-Q1); las rutas exigen además el módulo PARCELS. 10.1: también los de carga
  // (módulo CARGO).
  'rates.manage': {
    module: 'PARCELS',
    sensitive: false,
    description: 'Gestionar los tarifarios de encomiendas y de carga, y las categorías de mercancía',
  },
  // Fase 9.2: recepción de encomiendas (módulo PARCELS).
  'shipments.receive': {
    module: 'PARCELS',
    sensitive: false,
    description: 'Cotizar y recibir encomiendas, con su cobro y su clave de entrega',
  },
  'shipments.read': { module: 'PARCELS', sensitive: false, description: 'Buscar y ver las encomiendas' },
  'shipments.configure': {
    module: 'PARCELS',
    sensitive: true,
    description: 'Configurar la clave de entrega y el pago en destino de las encomiendas',
  },
  // Fase 9.3: almacenes y traslados (módulo PARCELS); ver, con shipments.read.
  'warehouses.manage': {
    module: 'PARCELS',
    sensitive: false,
    description: 'Agregar, renombrar y archivar almacenes',
  },
  'transfers.manage': {
    module: 'PARCELS',
    sensitive: false,
    description: 'Cargar, cerrar, despachar y anular traslados de bultos',
  },
  'transfers.receive': {
    module: 'PARCELS',
    sensitive: false,
    description: 'Recibir traslados y registrar lo dañado, lo faltante y lo de más',
  },
  'transfers.incidents': {
    module: 'PARCELS',
    sensitive: true,
    description: 'Confirmar la pérdida de un bulto que faltó en un traslado',
  },
  // Fase 9.4a: entrega (módulo PARCELS).
  'shipments.deliver': {
    module: 'PARCELS',
    sensitive: false,
    description: 'Entregar encomiendas, cobrar el pago en destino y registrar a quién autoriza el remitente',
  },
  'shipments.pin.reset': {
    module: 'PARCELS',
    sensitive: true,
    description: 'Reemplazar la clave de entrega a pedido del remitente, o aprobar su reemplazo',
  },
  // Fase 9.4b: excepciones de la entrega (módulo PARCELS).
  'shipments.deliver.exceptional.approve': {
    module: 'PARCELS',
    sensitive: true,
    description: 'Aprobar la entrega excepcional de una encomienda sin su clave',
  },
  'shipments.return': {
    module: 'PARCELS',
    sensitive: true,
    description: 'Devolver una encomienda a su remitente',
  },
  'shipments.cancel': {
    module: 'PARCELS',
    sensitive: true,
    description: 'Anular la recepción de una encomienda que no ha salido de su sucursal',
  },
  'shipments.pickup.change': {
    module: 'PARCELS',
    sensitive: true,
    description: 'Cambiar la sucursal de recojo de una encomienda a otra del mismo distrito',
  },
  // Fase 10.1: pedidos de carga y de vehículos, y su cotización (módulos CARGO o VEHICLE_TRANSPORT).
  'cargo.quote': {
    module: 'CARGO',
    sensitive: false,
    description: 'Registrar pedidos de carga y de vehículos, cotizarlos y anotar su aceptación',
  },
  'cargo.read': {
    module: 'CARGO',
    sensitive: false,
    description: 'Buscar y ver los pedidos de carga y sus cotizaciones',
  },
  'cargo.quote.override': {
    module: 'CARGO',
    sensitive: true,
    description: 'Cotizar la carga con un total distinto del calculado, con su motivo',
  },
  'cargo.configure': {
    module: 'CARGO',
    sensitive: true,
    description: 'Configurar la vigencia y los términos de las cotizaciones de carga, y el pago en destino',
  },
  // Fase 10.2a: contratar lo cotizado (la venta con su pago).
  'cargo.contract': {
    module: 'CARGO',
    sensitive: false,
    description: 'Contratar la carga y los vehículos cotizados y registrar su pago',
  },
  // Fase 10.2b: asignar lo contratado a un viaje y aprobar (cuatro ojos) lo que exige aprobación manual.
  'cargo.assign': {
    module: 'CARGO',
    sensitive: false,
    description: 'Asignar la carga y los vehículos contratados a un viaje y liberar esas asignaciones',
  },
  'cargo.assignment.approve': {
    module: 'CARGO',
    sensitive: true,
    description:
      'Aprobar o rechazar las asignaciones de carga que pidió otra persona en zonas con aprobación manual',
  },
  'cargo.load': {
    module: 'CARGO',
    sensitive: false,
    description: 'Anotar la carga y la descarga de la carga y los vehículos en cada parada del viaje',
  },
  'cargo.deliver': {
    module: 'CARGO',
    sensitive: false,
    description:
      'Entregar la carga y los vehículos, cobrar el pago en destino, anotar a quién autoriza el remitente y tomar las fotos',
  },
  // Fase 10.3c: anulación con devolución (F10-Q14) y manifiesto de carga y de vehículos (F10-Q15).
  'cargo.refund': {
    module: 'CARGO',
    sensitive: true,
    description: 'Anular un pedido de carga contratado antes de cargarlo y decidir cuánto se devuelve',
  },
  'cargo.manifest': {
    module: 'CARGO',
    sensitive: true,
    description:
      'Emitir y ver manifiestos de carga y de vehículos (con los documentos completos de remitentes y consignatarios)',
  },
} as const satisfies Record<string, { module: string; sensitive: boolean; description: string }>;

export type PermissionCode = keyof typeof PERMISSION_CATALOG;

export const PERMISSION_CODES = Object.keys(PERMISSION_CATALOG) as PermissionCode[];

export const ROLE_TEMPLATES = {
  ADMIN: { name: 'Administrador', permissions: PERMISSION_CODES },
} as const satisfies Record<string, { name: string; permissions: readonly PermissionCode[] }>;
