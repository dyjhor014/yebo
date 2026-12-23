'use client';

import {
  CargoApprovalsResponseSchema,
  CargoDeskBoardSchema,
  CargoDeskSchema,
  CargoDeskTripsResponseSchema,
  CargoManifestSchema,
  CargoManifestsResponseSchema,
  CargoOrderSchema,
  CargoOrdersResponseSchema,
  CargoPricingSchema,
  CargoSettingsSchema,
  CargoTrackingSchema,
  TripCargoSchema,
  type AcceptCargoQuoteRequest,
  type CargoDeliverRequest,
  type CargoDeskLegQuery,
  type CargoOrdersQuery,
  type CargoQuoteRequest,
  type CargoSettings,
  type ContractCargoOrderRequest,
  type CreateCargoOrderRequest,
  type IssueCargoQuoteRequest,
  type QuickCargoSaleRequest,
  type RefundCargoOrderRequest,
  DeliveryDeskSchema,
  ExceptionalDeliveriesResponseSchema,
  PickupOptionsSchema,
  UncollectedResponseSchema,
  type ChangePickupRequest,
  type CollectRequest,
  type DeliverRequest,
  type EvidenceKind,
  type ExceptionalDeliverRequest,
  type ExceptionalRequest,
  type ExceptionsQuery,
  DeliverySettingsSchema,
  GoodsCategoriesResponseSchema,
  GoodsCategorySchema,
  RatePlacesResponseSchema,
  RateQuoteSchema,
  RateTableSchema,
  RateTablesResponseSchema,
  RateVersionSchema,
  RevealPartyResponseSchema,
  ShipmentAuthorizationSchema,
  ShipmentAuthorizationsResponseSchema,
  ShipmentDeskSchema,
  ShipmentOptionsSchema,
  ShipmentSchema,
  ShipmentSettingsSchema,
  ShipmentsResponseSchema,
  TrackingResponseSchema,
  type AssignCargoRequest,
  type AuthorizePickupRequest,
  type CreateShipmentRequest,
  type PartyDocument,
  type PartyRole,
  type ResetPinRequest,
  type ReturnRequest,
  type RevealPartyRequest,
  type ShipmentQuoteRequest,
  type ShipmentsQuery,
  StoredPackagesResponseSchema,
  WarehousePlacesResponseSchema,
  TransferDeskTripsResponseSchema,
  TransferSchema,
  TransfersResponseSchema,
  type MeasurePackageRequest,
  type ReceivePackageRequest,
  type TransferRequest,
  type TransfersQuery,
  WarehouseSchema,
  WarehousesResponseSchema,
  type CreateGoodsCategoryRequest,
  type CreateWarehouseRequest,
  type DeliverySettings,
  type PublishRateDraftRequest,
  type RateQuoteRequest,
  type RateService,
  type SaveRateDraftRequest,
  type ShipmentSettings,
  type UpdateGoodsCategoryRequest,
  BoardingPassengerSchema,
  BoardingSearchResponseSchema,
  BoardingTripsResponseSchema,
  BoardingViewSchema,
  CareListResponseSchema,
  ManifestSchema,
  ManifestsResponseSchema,
  type BoardRequest,
  type IssueManifestRequest,
  BookingSchema,
  BookingSettingsSchema,
  BookingsResponseSchema,
  DeskBoardSchema,
  DeskCareConsentSchema,
  DeskChannelsResponseSchema,
  DeskCustomerResponseSchema,
  DeskTripsResponseSchema,
  IDEMPOTENCY_KEY_HEADER,
  type UpdateBookingSettings,
  TicketLinkRevokedSchema,
  TicketLinkSchema,
  TicketViewSchema,
  type ConfirmBookingRequestInput,
  type DeskSearchRequestInput,
  type ExchangeBookingRequest,
  type CreateBookingRequest,
  type DocType,
  EquipmentCatalogResponseSchema,
  EQUIPMENT_LIMITS,
  InspectionDetailSchema,
  InspectionsResponseSchema,
  VehicleEquipmentResponseSchema,
  VehicleEquipmentSchema,
  type AddVehicleEquipmentRequest,
  type CreateInspectionRequest,
  type TenantEquipmentItemRequest,
  type UpdateInspectionItemRequest,
  type UpdateVehicleEquipmentRequest,
  AgenciesResponseSchema,
  GenerateScheduleResponseSchema,
  ScheduleSchema,
  SchedulesResponseSchema,
  TripAvailabilitySchema,
  TripBlockSchema,
  TripBlocksResponseSchema,
  TripInspectionsResponseSchema,
  TripInventorySchema,
  TripSchema,
  TripsResponseSchema,
  CreateFaresResponseSchema,
  FareMatrixSchema,
  FareSchema,
  FaresResponseSchema,
  RouteSchema,
  RoutesResponseSchema,
  TraceImportResponseSchema,
  AgencySchema,
  BranchSchema,
  BranchesResponseSchema,
  LayoutAssignmentSchema,
  LayoutAssignmentsResponseSchema,
  LayoutSchema,
  LayoutVersionDetailSchema,
  LayoutsResponseSchema,
  LocationSchema,
  LocationsResponseSchema,
  SalesChannelSchema,
  SalesChannelsResponseSchema,
  VehicleDocumentFileSchema,
  VehicleDocumentSchema,
  VehicleDocumentsResponseSchema,
  VehicleSchema,
  VehicleTypeSchema,
  VehicleTypesResponseSchema,
  VehiclesResponseSchema,
  type CreateAgencyRequest,
  type CreateBlockRequest,
  type CreateScheduleRequest,
  type CreateTripRequest,
  type TripStatus,
  type UpdateScheduleRequest,
  type UpdateTripRequest,
  type CreateFaresRequest,
  type CreateRouteRequest,
  type FareService,
  type UpdateRouteRequest,
  type CreateBranchRequest,
  type CreateLayoutAssignmentRequest,
  type CreateLayoutRequest,
  type CreateVehicleRequest,
  type LayoutDocument,
  type LocationInput,
  type UpdateAgencyRequest,
  type UpdateBranchRequest,
  type UpdateLayoutRequest,
  type UpdateSalesChannelRequest,
  type UpdateVehicleRequest,
  type UpdateVehicleTypeRequest,
  type VehicleDocumentInput,
  type VehicleTypeInput,
} from '@yebo/contracts';
import { AuthRequestError, apiFetch, readCsrfCookie } from './auth-client';

/**
 * API del panel de la empresa para ubicaciones, flota y planos (Fase 6.4b), mismo origen y con el token CSRF. Cada
 * respuesta se valida con su contrato: si la API cambia, el panel falla aquí y no más adelante.
 */
type Schema<T> = { parse: (value: unknown) => T };

async function get<T>(schema: Schema<T>, path: string): Promise<T> {
  return schema.parse(await (await apiFetch(path)).json());
}

async function send<T>(
  schema: Schema<T>,
  path: string,
  body?: unknown,
  method: 'POST' | 'PUT' | 'DELETE' = 'POST',
  headers?: Record<string, string>,
): Promise<T> {
  const res = await apiFetch(path, {
    method,
    csrf: readCsrfCookie(),
    body: body === undefined ? undefined : JSON.stringify(body),
    headers,
  });
  return schema.parse(await res.json());
}

// Ubicaciones, sucursales y canales (6.1)
export const locationsApi = {
  list: () => get(LocationsResponseSchema, '/api/v1/locations'),
  create: (input: LocationInput) => send(LocationSchema, '/api/v1/locations', input),
  update: (id: string, input: LocationInput) => send(LocationSchema, `/api/v1/locations/${id}`, input, 'PUT'),
  archive: (id: string) => send(LocationSchema, `/api/v1/locations/${id}/archive`),
  restore: (id: string) => send(LocationSchema, `/api/v1/locations/${id}/restore`),
  branches: () => get(BranchesResponseSchema, '/api/v1/branches'),
  createBranch: (input: CreateBranchRequest) => send(BranchSchema, '/api/v1/branches', input),
  updateBranch: (id: string, input: UpdateBranchRequest) =>
    send(BranchSchema, `/api/v1/branches/${id}`, input, 'PUT'),
  archiveBranch: (id: string) => send(BranchSchema, `/api/v1/branches/${id}/archive`),
  restoreBranch: (id: string) => send(BranchSchema, `/api/v1/branches/${id}/restore`),
  channels: () => get(SalesChannelsResponseSchema, '/api/v1/sales-channels'),
  updateChannel: (id: string, input: UpdateSalesChannelRequest) =>
    send(SalesChannelSchema, `/api/v1/sales-channels/${id}`, input, 'PUT'),
};

// Agencias externas (6.5), detrás del módulo AGENCIES
export const agenciesApi = {
  list: () => get(AgenciesResponseSchema, '/api/v1/agencies'),
  create: (input: CreateAgencyRequest) => send(AgencySchema, '/api/v1/agencies', input),
  update: (id: string, input: UpdateAgencyRequest) =>
    send(AgencySchema, `/api/v1/agencies/${id}`, input, 'PUT'),
  archive: (id: string) => send(AgencySchema, `/api/v1/agencies/${id}/archive`),
  restore: (id: string) => send(AgencySchema, `/api/v1/agencies/${id}/restore`),
};

// Flota (6.2) y asignación de planos (6.3)
export const fleetApi = {
  types: () => get(VehicleTypesResponseSchema, '/api/v1/vehicle-types'),
  createType: (input: VehicleTypeInput) => send(VehicleTypeSchema, '/api/v1/vehicle-types', input),
  updateType: (id: string, input: UpdateVehicleTypeRequest) =>
    send(VehicleTypeSchema, `/api/v1/vehicle-types/${id}`, input, 'PUT'),
  archiveType: (id: string) => send(VehicleTypeSchema, `/api/v1/vehicle-types/${id}/archive`),
  restoreType: (id: string) => send(VehicleTypeSchema, `/api/v1/vehicle-types/${id}/restore`),
  vehicles: () => get(VehiclesResponseSchema, '/api/v1/vehicles'),
  createVehicle: (input: CreateVehicleRequest) => send(VehicleSchema, '/api/v1/vehicles', input),
  updateVehicle: (id: string, input: UpdateVehicleRequest) =>
    send(VehicleSchema, `/api/v1/vehicles/${id}`, input, 'PUT'),
  documents: (vehicleId: string) =>
    get(VehicleDocumentsResponseSchema, `/api/v1/vehicles/${vehicleId}/documents`),
  createDocument: (vehicleId: string, input: VehicleDocumentInput) =>
    send(VehicleDocumentSchema, `/api/v1/vehicles/${vehicleId}/documents`, input),
  updateDocument: (vehicleId: string, documentId: string, input: VehicleDocumentInput) =>
    send(VehicleDocumentSchema, `/api/v1/vehicles/${vehicleId}/documents/${documentId}`, input, 'PUT'),
  archiveDocument: (vehicleId: string, documentId: string) =>
    send(VehicleDocumentSchema, `/api/v1/vehicles/${vehicleId}/documents/${documentId}/archive`),
  documentFileUrl: (vehicleId: string, documentId: string) =>
    `/api/v1/vehicles/${vehicleId}/documents/${documentId}/file`,
  assignments: (vehicleId: string) =>
    get(LayoutAssignmentsResponseSchema, `/api/v1/vehicles/${vehicleId}/layout-assignments`),
  assign: (vehicleId: string, input: CreateLayoutAssignmentRequest) =>
    send(LayoutAssignmentSchema, `/api/v1/vehicles/${vehicleId}/layout-assignments`, input),
  endAssignment: (vehicleId: string, assignmentId: string, validTo: string) =>
    send(LayoutAssignmentSchema, `/api/v1/vehicles/${vehicleId}/layout-assignments/${assignmentId}/end`, {
      validTo,
    }),
};

export const DOCUMENT_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const;

/** Sube el archivo de un documento (privado) y devuelve su id para referenciarlo en el documento. */
export async function uploadDocumentFile(file: File) {
  if (!(DOCUMENT_FILE_TYPES as readonly string[]).includes(file.type)) {
    throw new AuthRequestError(400, 'VALIDATION_FAILED', 'Usa un PDF, JPEG o PNG.');
  }
  if (file.size > 10 * 1024 * 1024) {
    throw new AuthRequestError(413, 'PAYLOAD_TOO_LARGE', 'El archivo pesa más de 10 MB.');
  }
  const res = await apiFetch('/api/v1/vehicle-documents/files', {
    method: 'POST',
    csrf: readCsrfCookie(),
    body: file,
    headers: { 'Content-Type': file.type },
  });
  return VehicleDocumentFileSchema.parse(await res.json());
}

// Planos (6.3)
export const layoutsApi = {
  list: () => get(LayoutsResponseSchema, '/api/v1/layouts'),
  create: (input: CreateLayoutRequest) => send(LayoutVersionDetailSchema, '/api/v1/layouts', input),
  update: (id: string, input: UpdateLayoutRequest) =>
    send(LayoutSchema, `/api/v1/layouts/${id}`, input, 'PUT'),
  archive: (id: string) => send(LayoutSchema, `/api/v1/layouts/${id}/archive`),
  restore: (id: string) => send(LayoutSchema, `/api/v1/layouts/${id}/restore`),
  version: (id: string, version: number) =>
    get(LayoutVersionDetailSchema, `/api/v1/layouts/${id}/versions/${version}`),
  publish: (id: string) => send(LayoutVersionDetailSchema, `/api/v1/layouts/${id}/publish`),
  saveDraft: (id: string, document: LayoutDocument) =>
    send(LayoutVersionDetailSchema, `/api/v1/layouts/${id}/draft`, { document }, 'PUT'),
};

// Rutas (7.1) y tarifas (7.2)
export const routesApi = {
  list: () => get(RoutesResponseSchema, '/api/v1/routes'),
  create: (input: CreateRouteRequest) => send(RouteSchema, '/api/v1/routes', input),
  update: (id: string, input: UpdateRouteRequest) => send(RouteSchema, `/api/v1/routes/${id}`, input, 'PUT'),
  archive: (id: string) => send(RouteSchema, `/api/v1/routes/${id}/archive`),
  restore: (id: string) => send(RouteSchema, `/api/v1/routes/${id}/restore`),
};

/** Tipo del archivo de traza por su extensión (el navegador no siempre lo conoce). */
const TRACE_TYPES: Record<string, string> = {
  gpx: 'application/gpx+xml',
  kml: 'application/vnd.google-earth.kml+xml',
};

/** Lee un GPX o un KML en la API y devuelve la traza (ya simplificada) para revisarla; no guarda nada. */
export async function importTrace(file: File) {
  const type = TRACE_TYPES[file.name.split('.').pop()?.toLowerCase() ?? ''];
  if (!type) throw new AuthRequestError(400, 'VALIDATION_FAILED', 'Usa un archivo GPX o KML (no KMZ).');
  if (file.size > 5 * 1024 * 1024) {
    throw new AuthRequestError(413, 'PAYLOAD_TOO_LARGE', 'El archivo pesa más de 5 MB.');
  }
  const res = await apiFetch('/api/v1/routes/traces/import', {
    method: 'POST',
    csrf: readCsrfCookie(),
    body: file,
    headers: { 'Content-Type': type },
  });
  return TraceImportResponseSchema.parse(await res.json());
}

export const faresApi = {
  list: (routeId: string) => get(FaresResponseSchema, `/api/v1/routes/${routeId}/fares`),
  matrix: (routeId: string, service: FareService, date: string) =>
    get(FareMatrixSchema, `/api/v1/routes/${routeId}/fares/matrix?service=${service}&date=${date}`),
  create: (routeId: string, input: CreateFaresRequest) =>
    send(CreateFaresResponseSchema, `/api/v1/routes/${routeId}/fares`, input),
  end: (id: string, validTo: string) => send(FareSchema, `/api/v1/fares/${id}/end`, { validTo }),
  cancel: (id: string) => send(FareSchema, `/api/v1/fares/${id}/cancel`),
};

// Programaciones (7.3b)
export const schedulesApi = {
  list: () => get(SchedulesResponseSchema, '/api/v1/schedules'),
  create: (input: CreateScheduleRequest) => send(ScheduleSchema, '/api/v1/schedules', input),
  update: (id: string, input: UpdateScheduleRequest) =>
    send(ScheduleSchema, `/api/v1/schedules/${id}`, input, 'PUT'),
  archive: (id: string) => send(ScheduleSchema, `/api/v1/schedules/${id}/archive`),
  restore: (id: string) => send(ScheduleSchema, `/api/v1/schedules/${id}/restore`),
  generate: (id: string) => send(GenerateScheduleResponseSchema, `/api/v1/schedules/${id}/generate`),
};

// Viajes (7.3a), inventario y bloqueos (7.4) y control preoperacional (7.E1)
export const tripsApi = {
  list: (q: { from: string; to: string; routeId?: string; status?: TripStatus }) => {
    const params = new URLSearchParams({ from: q.from, to: q.to });
    if (q.routeId) params.set('routeId', q.routeId);
    if (q.status) params.set('status', q.status);
    return get(TripsResponseSchema, `/api/v1/trips?${params.toString()}`);
  },
  get: (id: string) => get(TripSchema, `/api/v1/trips/${id}`),
  inventory: (id: string) => get(TripInventorySchema, `/api/v1/trips/${id}/inventory`),
  create: (input: CreateTripRequest) => send(TripSchema, '/api/v1/trips', input),
  update: (id: string, input: UpdateTripRequest) => send(TripSchema, `/api/v1/trips/${id}`, input, 'PUT'),
  open: (id: string) => send(TripSchema, `/api/v1/trips/${id}/open`),
  backToPlanned: (id: string) => send(TripSchema, `/api/v1/trips/${id}/back-to-planned`),
  cancel: (id: string, reason: string) => send(TripSchema, `/api/v1/trips/${id}/cancel`, { reason }),
  availability: (id: string) => get(TripAvailabilitySchema, `/api/v1/trips/${id}/availability`),
  blocks: (id: string) => get(TripBlocksResponseSchema, `/api/v1/trips/${id}/blocks`),
  block: (id: string, input: CreateBlockRequest) =>
    send(TripBlockSchema, `/api/v1/trips/${id}/blocks`, input),
  release: (id: string, blockId: string) =>
    send(TripBlockSchema, `/api/v1/trips/${id}/blocks/${blockId}/release`),
  inspections: (id: string) => get(TripInspectionsResponseSchema, `/api/v1/trips/${id}/inspections`),
};

// Equipamiento de unidades e inspecciones preoperacionales (7.E1): opcionales, nunca condicionan viajes ni ventas
export const equipmentApi = {
  catalog: () => get(EquipmentCatalogResponseSchema, '/api/v1/equipment-catalog'),
  createItem: (input: TenantEquipmentItemRequest) =>
    send(EquipmentCatalogResponseSchema, '/api/v1/equipment-catalog', input),
  updateItem: (id: string, input: TenantEquipmentItemRequest) =>
    send(EquipmentCatalogResponseSchema, `/api/v1/equipment-catalog/${id}`, input, 'PUT'),
  archiveItem: (id: string) =>
    send(EquipmentCatalogResponseSchema, `/api/v1/equipment-catalog/${id}/archive`),
  restoreItem: (id: string) =>
    send(EquipmentCatalogResponseSchema, `/api/v1/equipment-catalog/${id}/restore`),
  forVehicle: (vehicleId: string) =>
    get(VehicleEquipmentResponseSchema, `/api/v1/vehicles/${vehicleId}/equipment`),
  add: (vehicleId: string, input: AddVehicleEquipmentRequest) =>
    send(VehicleEquipmentResponseSchema, `/api/v1/vehicles/${vehicleId}/equipment`, input),
  update: (vehicleId: string, id: string, input: UpdateVehicleEquipmentRequest) =>
    send(VehicleEquipmentSchema, `/api/v1/vehicles/${vehicleId}/equipment/${id}`, input, 'PUT'),
  remove: (vehicleId: string, id: string) =>
    send(VehicleEquipmentSchema, `/api/v1/vehicles/${vehicleId}/equipment/${id}/remove`),
};

export const inspectionsApi = {
  forVehicle: (vehicleId: string) =>
    get(InspectionsResponseSchema, `/api/v1/vehicles/${vehicleId}/inspections`),
  get: (id: string) => get(InspectionDetailSchema, `/api/v1/inspections/${id}`),
  create: (input: CreateInspectionRequest) => send(InspectionDetailSchema, '/api/v1/inspections', input),
  updateNotes: (id: string, generalNotes: string | null) =>
    send(InspectionDetailSchema, `/api/v1/inspections/${id}`, { generalNotes }, 'PUT'),
  updateItem: (id: string, itemId: string, input: UpdateInspectionItemRequest) =>
    send(InspectionDetailSchema, `/api/v1/inspections/${id}/items/${itemId}`, input, 'PUT'),
  complete: (id: string) => send(InspectionDetailSchema, `/api/v1/inspections/${id}/complete`),
  discard: async (id: string) => {
    await apiFetch(`/api/v1/inspections/${id}`, { method: 'DELETE', csrf: readCsrfCookie() });
  },
  removePhoto: (id: string, photoId: string) =>
    send(InspectionDetailSchema, `/api/v1/inspections/${id}/photos/${photoId}`, undefined, 'DELETE'),
  photoUrl: (id: string, photoId: string) => `/api/v1/inspections/${id}/photos/${photoId}`,
};

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

/** Sube una foto de evidencia (de un elemento o general); la API la recodifica a JPEG sin metadatos. */
export async function uploadInspectionPhoto(id: string, itemId: string | null, file: File) {
  if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) {
    throw new AuthRequestError(400, 'VALIDATION_FAILED', 'Usa una foto JPEG, PNG o WebP.');
  }
  if (file.size > EQUIPMENT_LIMITS.photoMaxBytes) {
    throw new AuthRequestError(413, 'PAYLOAD_TOO_LARGE', 'La foto pesa más de 5 MB.');
  }
  const q = itemId ? `?itemId=${itemId}` : '';
  const res = await apiFetch(`/api/v1/inspections/${id}/photos${q}`, {
    method: 'POST',
    csrf: readCsrfCookie(),
    body: file,
    headers: { 'Content-Type': file.type },
  });
  return InspectionDetailSchema.parse(await res.json());
}

// Mostrador (8.6a): lecturas de quien vende, y la venta (8.2 y 8.3)
export const deskApi = {
  channels: () => get(DeskChannelsResponseSchema, '/api/v1/booking-desk/channels'),
  trips: (channelId: string, date: string) =>
    get(DeskTripsResponseSchema, `/api/v1/booking-desk/trips?channelId=${channelId}&date=${date}`),
  board: (tripId: string, q: { channelId: string; fromSeq: number; toSeq: number }) =>
    get(
      DeskBoardSchema,
      `/api/v1/booking-desk/trips/${tripId}?channelId=${q.channelId}&fromSeq=${q.fromSeq}&toSeq=${q.toSeq}`,
    ),
  customer: (docType: DocType, docNumber: string) =>
    send(DeskCustomerResponseSchema, '/api/v1/booking-desk/customer', { docType, docNumber }),
  search: (input: DeskSearchRequestInput) =>
    send(BookingsResponseSchema, '/api/v1/booking-desk/search', input),
  careConsent: () => get(DeskCareConsentSchema, '/api/v1/booking-desk/care-consent'),
};

export const bookingsApi = {
  create: (key: string, input: CreateBookingRequest) =>
    send(BookingSchema, '/api/v1/bookings', input, 'POST', { [IDEMPOTENCY_KEY_HEADER]: key }),
  confirm: (id: string, key: string, input: ConfirmBookingRequestInput) =>
    send(BookingSchema, `/api/v1/bookings/${id}/confirm`, input, 'POST', { [IDEMPOTENCY_KEY_HEADER]: key }),
  cancel: (id: string, reason: string) => send(BookingSchema, `/api/v1/bookings/${id}/cancel`, { reason }),
  list: (tripId: string) => get(BookingsResponseSchema, `/api/v1/bookings?tripId=${tripId}`),
  get: (id: string) => get(BookingSchema, `/api/v1/bookings/${id}`),
  cancelTicket: (ticketId: string, reason: string) =>
    send(BookingSchema, `/api/v1/tickets/${ticketId}/cancel`, { reason }),
  exchange: (id: string, key: string, input: ExchangeBookingRequest) =>
    send(BookingSchema, `/api/v1/bookings/${id}/exchange`, input, 'POST', { [IDEMPOTENCY_KEY_HEADER]: key }),
  settings: () => get(BookingSettingsSchema, '/api/v1/booking-settings'),
  saveSettings: (input: UpdateBookingSettings) =>
    send(BookingSettingsSchema, '/api/v1/booking-settings', input, 'PUT'),
};

// Boletos (8.6b): lo que se imprime y el enlace del pasajero
export const ticketsApi = {
  get: (id: string) => get(TicketViewSchema, `/api/v1/tickets/${id}`),
  share: (id: string) => send(TicketLinkSchema, `/api/v1/tickets/${id}/link`),
  revoke: (id: string) => send(TicketLinkRevokedSchema, `/api/v1/tickets/${id}/link/revoke`),
};

// Embarque, horas reales y manifiesto (8.5; lecturas de la 8.6c)
export const boardingApi = {
  trips: (date: string) => get(BoardingTripsResponseSchema, `/api/v1/boarding/trips?date=${date}`),
  view: (tripId: string) => get(BoardingViewSchema, `/api/v1/trips/${tripId}/boarding`),
  scan: (tripId: string, stopSeq: number, qr: string) =>
    send(BoardingPassengerSchema, `/api/v1/trips/${tripId}/boarding/scan`, { stopSeq, qr }),
  search: (tripId: string, docType: DocType, docNumber: string) =>
    send(BoardingSearchResponseSchema, `/api/v1/trips/${tripId}/boarding/search`, { docType, docNumber }),
  board: (tripId: string, input: BoardRequest) =>
    send(BoardingPassengerSchema, `/api/v1/trips/${tripId}/boarding`, input),
  deny: (tripId: string, input: { stopSeq: number; ticketId: string; reason: string }) =>
    send(BoardingPassengerSchema, `/api/v1/trips/${tripId}/boarding/deny`, input),
  undo: (tripId: string, input: { ticketId: string; reason: string }) =>
    send(BoardingPassengerSchema, `/api/v1/trips/${tripId}/boarding/undo`, input),
  care: (tripId: string) => get(CareListResponseSchema, `/api/v1/trips/${tripId}/boarding/care`),
  arrive: (tripId: string, seq: number) =>
    send(BoardingViewSchema, `/api/v1/trips/${tripId}/stops/${seq}/arrive`),
  depart: (tripId: string, seq: number) =>
    send(BoardingViewSchema, `/api/v1/trips/${tripId}/stops/${seq}/depart`),
  revertLast: (tripId: string, reason: string) =>
    send(BoardingViewSchema, `/api/v1/trips/${tripId}/stops/revert-last`, { reason }),
};

export const manifestsApi = {
  list: (tripId: string) => get(ManifestsResponseSchema, `/api/v1/trips/${tripId}/manifests`),
  get: (id: string) => get(ManifestSchema, `/api/v1/manifests/${id}`),
  issue: (tripId: string, input: IssueManifestRequest) =>
    send(ManifestSchema, `/api/v1/trips/${tripId}/manifests`, input),
};

// Tarifario de encomiendas (9.1; pantallas de la 9.6a)
export const ratesApi = {
  places: () => get(RatePlacesResponseSchema, '/api/v1/rate-places'),
  list: () => get(RateTablesResponseSchema, '/api/v1/rate-tables'),
  create: (name: string, service: RateService) =>
    send(RateTableSchema, '/api/v1/rate-tables', { name, service }),
  rename: (id: string, name: string) => send(RateTableSchema, `/api/v1/rate-tables/${id}`, { name }, 'PUT'),
  archive: (id: string) => send(RateTableSchema, `/api/v1/rate-tables/${id}/archive`),
  restore: (id: string) => send(RateTableSchema, `/api/v1/rate-tables/${id}/restore`),
  version: (id: string, version: number) =>
    get(RateVersionSchema, `/api/v1/rate-tables/${id}/versions/${version}`),
  saveDraft: (id: string, input: SaveRateDraftRequest) =>
    send(RateVersionSchema, `/api/v1/rate-tables/${id}/draft`, input, 'PUT'),
  publish: (id: string, input: PublishRateDraftRequest) =>
    send(RateVersionSchema, `/api/v1/rate-tables/${id}/draft/publish`, input),
  cancel: (id: string, version: number) =>
    send(RateVersionSchema, `/api/v1/rate-tables/${id}/versions/${version}/cancel`),
  quote: (id: string, input: RateQuoteRequest) =>
    send(RateQuoteSchema, `/api/v1/rate-tables/${id}/quote`, input),
  categories: () => get(GoodsCategoriesResponseSchema, '/api/v1/goods-categories'),
  createCategory: (input: CreateGoodsCategoryRequest) =>
    send(GoodsCategorySchema, '/api/v1/goods-categories', input),
  updateCategory: (id: string, input: UpdateGoodsCategoryRequest) =>
    send(GoodsCategorySchema, `/api/v1/goods-categories/${id}`, input, 'PUT'),
  archiveCategory: (id: string) => send(GoodsCategorySchema, `/api/v1/goods-categories/${id}/archive`),
  restoreCategory: (id: string) => send(GoodsCategorySchema, `/api/v1/goods-categories/${id}/restore`),
};

// Almacenes (9.3; pantalla de la 9.6a)
export const warehousesApi = {
  places: () => get(WarehousePlacesResponseSchema, '/api/v1/warehouse-places'),
  list: () => get(WarehousesResponseSchema, '/api/v1/warehouses'),
  create: (input: CreateWarehouseRequest) => send(WarehouseSchema, '/api/v1/warehouses', input),
  rename: (id: string, name: string) => send(WarehouseSchema, `/api/v1/warehouses/${id}`, { name }, 'PUT'),
  archive: (id: string) => send(WarehouseSchema, `/api/v1/warehouses/${id}/archive`),
  restore: (id: string) => send(WarehouseSchema, `/api/v1/warehouses/${id}/restore`),
  packages: (id: string) => get(StoredPackagesResponseSchema, `/api/v1/warehouses/${id}/packages`),
};

// Ajustes de encomiendas (9.2 y 9.4; pantalla de la 9.6a)
export const parcelSettingsApi = {
  shipment: () => get(ShipmentSettingsSchema, '/api/v1/shipment-settings'),
  saveShipment: (input: ShipmentSettings) =>
    send(ShipmentSettingsSchema, '/api/v1/shipment-settings', input, 'PUT'),
  delivery: () => get(DeliverySettingsSchema, '/api/v1/delivery-settings'),
  saveDelivery: (input: DeliverySettings) =>
    send(DeliverySettingsSchema, '/api/v1/delivery-settings', input, 'PUT'),
};

// Encomiendas (9.2 a 9.5; pantallas de la 9.6b)
export const shipmentsApi = {
  desk: () => get(ShipmentDeskSchema, '/api/v1/shipment-desk'),
  quote: (input: ShipmentQuoteRequest) => send(RateQuoteSchema, '/api/v1/shipment-desk/quote', input),
  create: (key: string, input: CreateShipmentRequest) =>
    send(ShipmentSchema, '/api/v1/shipments', input, 'POST', { [IDEMPOTENCY_KEY_HEADER]: key }),
  options: () => get(ShipmentOptionsSchema, '/api/v1/shipment-options'),
  list: (q: ShipmentsQuery) =>
    get(
      ShipmentsResponseSchema,
      `/api/v1/shipments?${new URLSearchParams(
        Object.entries(q).flatMap(([k, v]) => (v ? [[k, v]] : [])),
      ).toString()}`,
    ),
  get: (id: string) => get(ShipmentSchema, `/api/v1/shipments/${id}`),
  tracking: (id: string) => get(TrackingResponseSchema, `/api/v1/shipments/${id}/tracking`),
  reveal: (id: string, role: PartyRole, input: RevealPartyRequest) =>
    send(RevealPartyResponseSchema, `/api/v1/shipments/${id}/parties/${role.toLowerCase()}/reveal`, input),
  authorizePickup: (id: string, input: AuthorizePickupRequest) =>
    send(ShipmentSchema, `/api/v1/shipments/${id}/pickup-authorizations`, input),
  revokePickup: (id: string, authorizationId: string, sender: PartyDocument) =>
    send(ShipmentSchema, `/api/v1/shipments/${id}/pickup-authorizations/${authorizationId}/revoke`, sender),
  authorizations: () => get(ShipmentAuthorizationsResponseSchema, '/api/v1/shipment-authorizations'),
  requestPinReset: (id: string, reason: string) =>
    send(ShipmentAuthorizationSchema, `/api/v1/shipments/${id}/pin-reset-requests`, { reason }),
  resetPin: (id: string, input: ResetPinRequest) =>
    send(ShipmentSchema, `/api/v1/shipments/${id}/pin-reset`, input),
  returnToSender: (id: string, input: ReturnRequest) =>
    send(ShipmentSchema, `/api/v1/shipments/${id}/return`, input),
  cancel: (id: string, reason: string) => send(ShipmentSchema, `/api/v1/shipments/${id}/cancel`, { reason }),
};

// Traslados (API de la 9.3; pantallas de la 9.6c)
const transferAction = (id: string, action: string, body: unknown = {}) =>
  send(TransferSchema, `/api/v1/transfers/${id}/${action}`, body);
export const transfersApi = {
  list: (q: TransfersQuery) =>
    get(
      TransfersResponseSchema,
      `/api/v1/transfers?${new URLSearchParams(
        Object.entries(q).flatMap(([k, v]) => (v ? [[k, String(v)]] : [])),
      ).toString()}`,
    ),
  get: (id: string) => get(TransferSchema, `/api/v1/transfers/${id}`),
  deskTrips: (date: string) =>
    get(TransferDeskTripsResponseSchema, `/api/v1/transfer-desk/trips?date=${date}`),
  stored: (warehouseId: string) =>
    get(StoredPackagesResponseSchema, `/api/v1/warehouses/${warehouseId}/packages`),
  create: (input: TransferRequest) => send(TransferSchema, '/api/v1/transfers', input),
  load: (id: string, code: string) => transferAction(id, 'packages', { code }),
  unload: (id: string, packageId: string) => transferAction(id, 'packages/remove', { packageId }),
  ready: (id: string) => transferAction(id, 'ready'),
  reopen: (id: string) => transferAction(id, 'reopen'),
  cancel: (id: string, reason: string) => transferAction(id, 'cancel', { reason }),
  dispatch: (id: string) => transferAction(id, 'dispatch'),
  receive: (id: string, input: ReceivePackageRequest) => transferAction(id, 'receive', input),
  close: (id: string) => transferAction(id, 'close'),
  confirmLoss: (id: string, packageId: string, reason: string) =>
    transferAction(id, `packages/${packageId}/lost`, { reason }),
  measure: async (packageId: string, size: MeasurePackageRequest) => {
    await apiFetch(`/api/v1/shipment-packages/${packageId}/measure`, {
      method: 'POST',
      csrf: readCsrfCookie(),
      body: JSON.stringify(size),
    });
  },
  /** Una foto del daño (JPEG), ya reducida en el equipo. */
  incidentPhoto: async (incidentId: string, photo: Blob) =>
    ShipmentSchema.parse(
      await (
        await apiFetch(`/api/v1/shipment-incidents/${incidentId}/evidence?kind=PHOTO`, {
          method: 'POST',
          csrf: readCsrfCookie(),
          body: photo,
          headers: { 'Content-Type': 'image/jpeg' },
        })
      ).json(),
    ),
  photoUrl: (shipmentId: string, evidenceId: string) =>
    `/api/v1/shipments/${shipmentId}/evidence/${evidenceId}`,
};

// Entregar y excepciones (API de las 9.4a–9.4c; pantallas de la 9.6d)
const evidenceUpload = async (path: string, kind: EvidenceKind, photo: Blob) =>
  ShipmentSchema.parse(
    await (
      await apiFetch(`/api/v1/${path}/evidence?kind=${kind}`, {
        method: 'POST',
        csrf: readCsrfCookie(),
        body: photo,
        headers: { 'Content-Type': 'image/jpeg' },
      })
    ).json(),
  );
export const deliveriesApi = {
  desk: () => get(DeliveryDeskSchema, '/api/v1/delivery-desk'),
  deliver: (id: string, input: DeliverRequest) =>
    send(ShipmentSchema, `/api/v1/shipments/${id}/deliver`, input),
  collect: (key: string, id: string, input: CollectRequest) =>
    send(ShipmentSchema, `/api/v1/shipments/${id}/collect`, input, 'POST', { [IDEMPOTENCY_KEY_HEADER]: key }),
  askExceptional: (id: string, input: ExceptionalRequest) =>
    send(ShipmentAuthorizationSchema, `/api/v1/shipments/${id}/exceptional-requests`, input),
  deliverExceptional: (id: string, input: ExceptionalDeliverRequest) =>
    send(ShipmentSchema, `/api/v1/shipments/${id}/deliver-exceptional`, input),
  approveExceptional: (authorizationId: string) =>
    send(ShipmentAuthorizationSchema, `/api/v1/exceptional-requests/${authorizationId}/approve`, {}),
  approvePinReset: (authorizationId: string) =>
    send(ShipmentAuthorizationSchema, `/api/v1/shipment-authorizations/${authorizationId}/approve`, {}),
  /** Evidencia de un pedido de entrega excepcional, o de una entrega ya hecha (JPEG, ya reducida). */
  requestEvidence: (authorizationId: string, kind: EvidenceKind, photo: Blob) =>
    evidenceUpload(`exceptional-requests/${authorizationId}`, kind, photo),
  deliveryEvidence: (deliveryId: string, kind: EvidenceKind, photo: Blob) =>
    evidenceUpload(`deliveries/${deliveryId}`, kind, photo),
  /** El documento y la firma se ven con un motivo, que queda registrado. */
  evidenceUrl: (shipmentId: string, evidenceId: string, personal: boolean) =>
    `/api/v1/shipments/${shipmentId}/evidence/${evidenceId}${personal ? '?purpose=CUSTOMER_SERVICE' : ''}`,
  report: (q: ExceptionsQuery) =>
    get(
      ExceptionalDeliveriesResponseSchema,
      `/api/v1/exceptional-deliveries?${new URLSearchParams(
        Object.entries(q).flatMap(([k, v]) => (v ? [[k, v]] : [])),
      ).toString()}`,
    ),
  uncollected: () => get(UncollectedResponseSchema, '/api/v1/uncollected-shipments'),
  pickupOptions: (id: string) => get(PickupOptionsSchema, `/api/v1/shipments/${id}/pickup-branches`),
  changePickup: (id: string, input: ChangePickupRequest) =>
    send(ShipmentSchema, `/api/v1/shipments/${id}/pickup-branch`, input),
};

// Carga y vehículos (API de la 10.1 a la 10.3 y lecturas de la 10.5a)
const cargoAction = (id: string, action: string, body: unknown, key?: string) =>
  send(
    CargoOrderSchema,
    `/api/v1/cargo-orders/${id}/${action}`,
    body,
    'POST',
    key === undefined ? undefined : { [IDEMPOTENCY_KEY_HEADER]: key },
  );
const cargoPhoto = async (id: string, target: string, photo: Blob) =>
  CargoOrderSchema.parse(
    await (
      await apiFetch(`/api/v1/cargo-orders/${id}/${target}`, {
        method: 'POST',
        csrf: readCsrfCookie(),
        body: photo,
        headers: { 'Content-Type': 'image/jpeg' },
      })
    ).json(),
  );
const search = (q: Record<string, string | undefined>) =>
  new URLSearchParams(Object.entries(q).flatMap(([k, v]) => (v ? [[k, v]] : []))).toString();
export const cargoApi = {
  desk: () => get(CargoDeskSchema, '/api/v1/cargo-desk'),
  trips: (leg: CargoDeskLegQuery) =>
    get(CargoDeskTripsResponseSchema, `/api/v1/cargo-desk/trips?${search(leg)}`),
  board: (tripId: string, leg: CargoDeskLegQuery) =>
    get(CargoDeskBoardSchema, `/api/v1/cargo-desk/trips/${tripId}?${search(leg)}`),
  approvals: () => get(CargoApprovalsResponseSchema, '/api/v1/cargo-desk/approvals'),
  settings: () => get(CargoSettingsSchema, '/api/v1/cargo-settings'),
  saveSettings: (input: CargoSettings) => send(CargoSettingsSchema, '/api/v1/cargo-settings', input, 'PUT'),
  create: (key: string, input: CreateCargoOrderRequest) =>
    send(CargoOrderSchema, '/api/v1/cargo-orders', input, 'POST', { [IDEMPOTENCY_KEY_HEADER]: key }),
  list: (q: CargoOrdersQuery) => get(CargoOrdersResponseSchema, `/api/v1/cargo-orders?${search(q)}`),
  get: (id: string) => get(CargoOrderSchema, `/api/v1/cargo-orders/${id}`),
  tracking: (id: string) => get(CargoTrackingSchema, `/api/v1/cargo-orders/${id}/tracking`),
  preview: (id: string, input: CargoQuoteRequest) =>
    send(CargoPricingSchema, `/api/v1/cargo-orders/${id}/quotes/preview`, input),
  issue: (id: string, input: IssueCargoQuoteRequest) => cargoAction(id, 'quotes', input),
  accept: (id: string, version: number, input: AcceptCargoQuoteRequest) =>
    cargoAction(id, `quotes/${version}/accept`, input),
  reject: (id: string, version: number, reason: string) =>
    cargoAction(id, `quotes/${version}/reject`, { reason }),
  contract: (id: string, key: string, input: ContractCargoOrderRequest) =>
    cargoAction(id, 'contract', input, key),
  quickSale: (id: string, key: string, input: QuickCargoSaleRequest) =>
    cargoAction(id, 'quick-sale', input, key),
  assign: (id: string, input: AssignCargoRequest) => cargoAction(id, 'assignments', input),
  approve: (id: string, assignmentId: string) => cargoAction(id, `assignments/${assignmentId}/approve`, {}),
  decline: (id: string, assignmentId: string, reason: string) =>
    cargoAction(id, `assignments/${assignmentId}/reject`, { reason }),
  release: (id: string, assignmentId: string, reason: string) =>
    cargoAction(id, `assignments/${assignmentId}/release`, { reason }),
  // La carga del viaje y su manifiesto (10.3a, 10.3c y pantallas de la 10.5c)
  onTrip: (tripId: string) => get(TripCargoSchema, `/api/v1/cargo-trips/${tripId}`),
  load: (id: string, assignmentId: string, notes: string | null) =>
    cargoAction(id, `assignments/${assignmentId}/load`, { notes }),
  revertLoad: (id: string, assignmentId: string, reason: string) =>
    cargoAction(id, `assignments/${assignmentId}/revert-load`, { reason }),
  unload: (id: string, assignmentId: string, notes: string | null) =>
    cargoAction(id, `assignments/${assignmentId}/unload`, { notes }),
  /** Una foto del renglón al cargarlo (JPEG, ya reducida). */
  loadPhoto: (id: string, assignmentId: string, photo: Blob) =>
    cargoPhoto(id, `assignments/${assignmentId}/photos`, photo),
  // Entregar (10.3b y pantallas de la 10.5d)
  collect: (key: string, id: string, input: CollectRequest) => cargoAction(id, 'collect', input, key),
  deliver: (id: string, input: CargoDeliverRequest) => cargoAction(id, 'deliver', input),
  deliveryPhoto: (id: string, photo: Blob) => cargoPhoto(id, 'delivery/photos', photo),
  photoUrl: (id: string, evidenceId: string) => `/api/v1/cargo-orders/${id}/photos/${evidenceId}`,
  manifests: (tripId: string) => get(CargoManifestsResponseSchema, `/api/v1/trips/${tripId}/cargo-manifests`),
  manifest: (id: string) => get(CargoManifestSchema, `/api/v1/cargo-manifests/${id}`),
  issueManifest: (tripId: string, stopSeq: number | null) =>
    send(CargoManifestSchema, `/api/v1/trips/${tripId}/cargo-manifests`, { stopSeq }),
  cancel: (id: string, reason: string) => cargoAction(id, 'cancel', { reason }),
  refund: (id: string, input: RefundCargoOrderRequest) => cargoAction(id, 'refund', input),
  authorizePickup: (id: string, input: AuthorizePickupRequest) =>
    cargoAction(id, 'pickup-authorizations', input),
  revokePickup: (id: string, authorizationId: string, sender: PartyDocument) =>
    cargoAction(id, `pickup-authorizations/${authorizationId}/revoke`, sender),
};
