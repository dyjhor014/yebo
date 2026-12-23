'use client';

import { useParams } from 'next/navigation';
import type { ReactNode } from 'react';
import { AgenciesView } from '@/components/agencies/agencies-view';
import { BoardingList } from '@/components/boarding/boarding-list';
import { BoardingScan } from '@/components/boarding/boarding-scan';
import { BoardingTripView } from '@/components/boarding/boarding-trip';
import { ManifestView } from '@/components/boarding/manifest-view';
import { DeparturesView } from '@/components/departures/departures-view';
import { InspectionView } from '@/components/equipment/inspection-view';
import { FaresView } from '@/components/fares/fares-view';
import { FleetView } from '@/components/fleet/fleet-view';
import { LayoutDetail } from '@/components/layouts/layout-detail';
import { LayoutsView } from '@/components/layouts/layouts-view';
import { LocationsView } from '@/components/locations/locations-view';
import { BookingSettingsView } from '@/components/sales/booking-settings-view';
import { BookingsView } from '@/components/sales/bookings-view';
import { SellView } from '@/components/sales/sell-view';
import { TicketsView } from '@/components/ticket/tickets-view';
import { RoutesView } from '@/components/routes/routes-view';
import { SchedulesView } from '@/components/trips/schedules-view';
import { TripDetail } from '@/components/trips/trip-detail';
import { TripsView } from '@/components/trips/trips-view';
import { ParcelPrintView } from '@/components/parcels/parcel-print-view';
import { ParcelSettingsView } from '@/components/parcels/parcel-settings-view';
import { ReceiveView } from '@/components/parcels/receive-view';
import { ShipmentsView } from '@/components/parcels/shipments-view';
import { TransferReceive } from '@/components/parcels/transfer-receive';
import { DeliverView } from '@/components/parcels/deliver-view';
import { ExceptionsView } from '@/components/parcels/exceptions-view';
import { TransfersView } from '@/components/parcels/transfers-view';
import { RatesView } from '@/components/parcels/rates-view';
import { WarehousesView } from '@/components/parcels/warehouses-view';
import { ApprovalsView } from '@/components/cargo/approvals-view';
import { AssignView } from '@/components/cargo/assign-view';
import { CargoManifestView } from '@/components/cargo/cargo-manifest-view';
import { DeliverCargoView } from '@/components/cargo/deliver-cargo-view';
import { CargoSettingsView } from '@/components/cargo/cargo-settings-view';
import { LoadingView } from '@/components/cargo/loading-view';
import { NewOrderView } from '@/components/cargo/new-order-view';
import { OrdersView } from '@/components/cargo/orders-view';
import { QuickSaleView } from '@/components/cargo/quick-sale-view';
import { QuotePrintView } from '@/components/cargo/quote-print-view';
import { CARGO_MODULES } from './panel-shell';
import { usePanel } from './panel-session';

/** Sin el permiso de la sección: lo explica (la API también lo rechaza). */
function Guard({ permission, children }: { permission: string; children: ReactNode }) {
  const { can } = usePanel();
  if (can(permission)) return <>{children}</>;
  return (
    <p className="px-4 py-10 text-ink-muted sm:px-8 lg:px-10">
      Tu acceso no incluye esta sección: pide a un administrador de la empresa el permiso que necesitas.
    </p>
  );
}

export function LocationsSection() {
  return (
    <Guard permission="locations.manage">
      <LocationsView />
    </Guard>
  );
}

/** Agencias externas (Fase 6.5b): además del permiso, la empresa necesita el módulo AGENCIES, que activa YEBO. */
export function AgenciesSection() {
  const { hasModule } = usePanel();
  return (
    <Guard permission="agencies.manage">
      {hasModule('AGENCIES') ? (
        <AgenciesView />
      ) : (
        <p className="px-4 py-10 text-ink-muted sm:px-8 lg:px-10">
          Tu empresa aún no tiene el módulo de agencias externas. Si quieres vender por agencias, pídelo a
          YEBO.
        </p>
      )}
    </Guard>
  );
}

export function FleetSection() {
  const { can } = usePanel();
  return (
    <Guard permission="fleet.manage">
      <FleetView canLayouts={can('layouts.manage')} />
    </Guard>
  );
}

export function LayoutsSection() {
  const { company } = usePanel();
  const modalities = [...new Set(company.services.map((s) => s.modality))].filter(
    (m): m is 'RIVER' | 'LAND' => m === 'RIVER' || m === 'LAND',
  );
  return (
    <Guard permission="layouts.manage">
      <LayoutsView modalities={modalities} />
    </Guard>
  );
}

export function LayoutDetailSection() {
  const { id } = useParams<{ id: string }>();
  return (
    <Guard permission="layouts.manage">
      <LayoutDetail id={id} />
    </Guard>
  );
}

/** Rutas (Fase 7.5a): paradas en orden, tiempos y trazas. */
export function RoutesSection() {
  return (
    <Guard permission="routes.manage">
      <RoutesView />
    </Guard>
  );
}

/** Tarifas (Fase 7.5a): matriz tramo × clase con vigencias. */
export function FaresSection() {
  return (
    <Guard permission="fares.manage">
      <FaresView />
    </Guard>
  );
}

/** Viajes (Fase 7.5b): agenda semanal por día. */
export function TripsSection() {
  return (
    <Guard permission="trips.manage">
      <TripsView />
    </Guard>
  );
}

/** Ficha del viaje (Fase 7.5b): itinerario, disponibilidad por tramo, bloqueos y control preoperacional. */
export function TripDetailSection() {
  const { id } = useParams<{ id: string }>();
  return (
    <Guard permission="trips.manage">
      <TripDetail id={id} />
    </Guard>
  );
}

/** Programaciones (Fase 7.5b): generan los viajes hasta 60 días. */
export function SchedulesSection() {
  return (
    <Guard permission="trips.manage">
      <SchedulesView />
    </Guard>
  );
}

/** Inspección preoperacional (Fase 7.5c): opcional, pensada para el celular. */
export function InspectionSection() {
  const { id } = useParams<{ id: string }>();
  return (
    <Guard permission="inspections.read">
      <InspectionView id={id} />
    </Guard>
  );
}

/** Vender pasaje (Fase 8.6a): además del permiso, la empresa necesita el módulo de pasajeros. */
export function SellSection() {
  return (
    <Guard permission="bookings.manage">
      <PassengersModule>
        <SellView />
      </PassengersModule>
    </Guard>
  );
}

/** Reservas y boletos (Fase 8.6b): buscar, reimprimir, cambiar y anular. */
export function BookingsSection() {
  return (
    <Guard permission="bookings.manage">
      <PassengersModule>
        <BookingsView />
      </PassengersModule>
    </Guard>
  );
}

/** Boletos de una reserva (Fase 8.6b): digital, PDF A4 y térmicas, y el enlace del pasajero. */
export function TicketsSection() {
  return (
    <Guard permission="bookings.manage">
      <PassengersModule>
        <TicketsView />
      </PassengersModule>
    </Guard>
  );
}

/** Embarque (Fase 8.6c): los viajes del día. */
export function BoardingSection() {
  return (
    <Guard permission="boarding.manage">
      <PassengersModule>
        <BoardingList />
      </PassengersModule>
    </Guard>
  );
}

/** Embarque de un viaje (Fase 8.6c): horas reales, pasajeros y manifiesto. */
export function BoardingTripSection() {
  const { id } = useParams<{ id: string }>();
  return (
    <Guard permission="boarding.manage">
      <PassengersModule>
        <BoardingTripView id={id} />
      </PassengersModule>
    </Guard>
  );
}

/** Embarque en el celular (Fase 8.6c): escanear boletos. */
export function BoardingScanSection() {
  const { id } = useParams<{ id: string }>();
  return (
    <Guard permission="boarding.manage">
      <PassengersModule>
        <BoardingScan id={id} />
      </PassengersModule>
    </Guard>
  );
}

/** Manifiesto emitido (Fase 8.6c): ver e imprimir. */
export function ManifestSection() {
  const { id } = useParams<{ id: string }>();
  return (
    <Guard permission="manifests.issue">
      <PassengersModule>
        <ManifestView id={id} />
      </PassengersModule>
    </Guard>
  );
}

export function BookingSettingsSection() {
  return (
    <Guard permission="bookings.configure">
      <PassengersModule>
        <BookingSettingsView />
      </PassengersModule>
    </Guard>
  );
}

/** Encomiendas (Fase 9.6a): además del permiso, la empresa necesita el módulo PARCELS, que activa YEBO. */
function ParcelsModule({ children }: { children: ReactNode }) {
  const { hasModule } = usePanel();
  if (hasModule('PARCELS')) return <>{children}</>;
  return (
    <p className="px-4 py-10 text-ink-muted sm:px-8 lg:px-10">
      Tu empresa aún no tiene el módulo de encomiendas. Si quieres recibir encomiendas, pídelo a YEBO.
    </p>
  );
}

/** Tarifarios de encomiendas (Fase 9.6a) y de carga (10.5e): basta uno de los dos módulos. */
export function RatesSection() {
  const { hasModule } = usePanel();
  return (
    <Guard permission="rates.manage">
      {hasModule('CARGO') ? (
        <RatesView />
      ) : (
        <ParcelsModule>
          <RatesView />
        </ParcelsModule>
      )}
    </Guard>
  );
}

/** Recibir encomiendas en el mostrador (Fase 9.6b). */
export function ReceiveSection() {
  return (
    <Guard permission="shipments.receive">
      <ParcelsModule>
        <ReceiveView />
      </ParcelsModule>
    </Guard>
  );
}

/** Buscar encomiendas y su ficha (Fase 9.6b). */
export function ShipmentsSection() {
  return (
    <Guard permission="shipments.read">
      <ParcelsModule>
        <ShipmentsView />
      </ParcelsModule>
    </Guard>
  );
}

/** Entregar en el mostrador (Fase 9.6d). */
export function DeliverSection() {
  return (
    <Guard permission="shipments.deliver">
      <Guard permission="shipments.read">
        <ParcelsModule>
          <DeliverView />
        </ParcelsModule>
      </Guard>
    </Guard>
  );
}

/** Lo que necesita una decisión: pedidos por aprobar, no recogidas y el reporte (Fase 9.6d). */
export function ExceptionsSection() {
  return (
    <Guard permission="shipments.read">
      <ParcelsModule>
        <ExceptionsView />
      </ParcelsModule>
    </Guard>
  );
}

/** Salidas de los viajes y su carga (Fases 9.8 y 10.5c), también sin el módulo de pasajeros. */
export function DeparturesSection() {
  const { hasModule } = usePanel();
  const view = <DeparturesView />;
  return (
    <Guard permission="boarding.manage">
      {CARGO_MODULES.some(hasModule) ? view : <ParcelsModule>{view}</ParcelsModule>}
    </Guard>
  );
}

/** Cargar y descargar en el muelle, con el celular y a pantalla completa (Fase 10.5c). */
export function CargoLoadingSection() {
  return (
    <Guard permission="cargo.load">
      <Guard permission="cargo.read">
        <CargoModule>
          <LoadingView />
        </CargoModule>
      </Guard>
    </Guard>
  );
}

/** El manifiesto de carga y vehículos, para ver e imprimir (Fase 10.5c). */
export function CargoManifestSection() {
  const { id } = useParams<{ id: string }>();
  return (
    <Guard permission="cargo.manifest">
      <CargoModule>
        <CargoManifestView id={id} />
      </CargoModule>
    </Guard>
  );
}

/** Traslados entre almacenes (Fase 9.6c). */
export function TransfersSection() {
  return (
    <Guard permission="shipments.read">
      <ParcelsModule>
        <TransfersView />
      </ParcelsModule>
    </Guard>
  );
}

/** Recibir un traslado en el celular, a pantalla completa (Fase 9.6c). */
export function TransferReceiveSection() {
  return (
    <Guard permission="transfers.receive">
      <Guard permission="shipments.read">
        <ParcelsModule>
          <TransferReceive />
        </ParcelsModule>
      </Guard>
    </Guard>
  );
}

/** Etiquetas y constancia (Fase 9.6b). */
export function ParcelPrintSection() {
  return (
    <Guard permission="shipments.read">
      <ParcelsModule>
        <ParcelPrintView />
      </ParcelsModule>
    </Guard>
  );
}

export function WarehousesSection() {
  const { can } = usePanel();
  return (
    <Guard permission="shipments.read">
      <ParcelsModule>
        <WarehousesView canManage={can('warehouses.manage')} />
      </ParcelsModule>
    </Guard>
  );
}

export function ParcelSettingsSection() {
  return (
    <Guard permission="shipments.configure">
      <ParcelsModule>
        <ParcelSettingsView />
      </ParcelsModule>
    </Guard>
  );
}

function PassengersModule({ children }: { children: ReactNode }) {
  const { hasModule } = usePanel();
  if (hasModule('PASSENGERS')) return <>{children}</>;
  return (
    <p className="px-4 py-10 text-ink-muted sm:px-8 lg:px-10">
      Tu empresa aún no tiene el módulo de pasajeros. Si quieres vender pasajes, pídelo a YEBO.
    </p>
  );
}

/** Carga y vehículos (Fase 10.5): la empresa necesita el módulo de carga o el de transporte de vehículos. */
function CargoModule({
  modules = CARGO_MODULES,
  children,
}: {
  modules?: readonly string[];
  children: ReactNode;
}) {
  const { hasModule } = usePanel();
  if (modules.some(hasModule)) return <>{children}</>;
  return (
    <p className="px-4 py-10 text-ink-muted sm:px-8 lg:px-10">
      Tu empresa aún no tiene el módulo de {modules.length > 1 ? 'carga ni el de ' : ''}transporte de
      vehículos. Si lo necesitas, pídelo a YEBO.
    </p>
  );
}

/** Registrar un pedido de carga (Fase 10.5a). */
export function NewOrderSection() {
  return (
    <Guard permission="cargo.quote">
      <Guard permission="cargo.read">
        <CargoModule>
          <NewOrderView />
        </CargoModule>
      </Guard>
    </Guard>
  );
}

/** Venta rápida de un vehículo (Fase 10.5a): cotiza, contrata y asigna a la vez. */
export function QuickSaleSection() {
  return (
    <Guard permission="cargo.quote">
      <Guard permission="cargo.contract">
        <Guard permission="cargo.assign">
          <Guard permission="cargo.read">
            <CargoModule modules={['VEHICLE_TRANSPORT']}>
              <QuickSaleView />
            </CargoModule>
          </Guard>
        </Guard>
      </Guard>
    </Guard>
  );
}

/** Buscar pedidos de carga y su ficha (Fase 10.5a). */
export function OrdersSection() {
  return (
    <Guard permission="cargo.read">
      <CargoModule>
        <OrdersView />
      </CargoModule>
    </Guard>
  );
}

/** Dar viaje a un pedido contratado (Fase 10.5b). */
export function AssignSection() {
  return (
    <Guard permission="cargo.assign">
      <Guard permission="cargo.read">
        <CargoModule>
          <AssignView />
        </CargoModule>
      </Guard>
    </Guard>
  );
}

/** Aprobar o rechazar lo que otra persona asignó (Fase 10.5b). */
export function ApprovalsSection() {
  return (
    <Guard permission="cargo.assignment.approve">
      <CargoModule>
        <ApprovalsView />
      </CargoModule>
    </Guard>
  );
}

/** La cotización impresa (Fase 10.5a). */
export function QuotePrintSection() {
  return (
    <Guard permission="cargo.read">
      <CargoModule>
        <QuotePrintView />
      </CargoModule>
    </Guard>
  );
}

export function CargoSettingsSection() {
  return (
    <Guard permission="cargo.configure">
      <CargoModule>
        <CargoSettingsView />
      </CargoModule>
    </Guard>
  );
}

/** Entregar la carga descargada, con el cobro en destino (Fase 10.5d). */
export function DeliverCargoSection() {
  return (
    <Guard permission="cargo.deliver">
      <Guard permission="cargo.read">
        <CargoModule>
          <DeliverCargoView />
        </CargoModule>
      </Guard>
    </Guard>
  );
}
