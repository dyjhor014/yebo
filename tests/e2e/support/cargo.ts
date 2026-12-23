import { randomUUID } from 'node:crypto';

/** Llamada a la API de la empresa, con la sesión de la página. */
export type Call = <T>(
  method: 'POST' | 'PUT' | 'GET',
  path: string,
  body?: unknown,
  key?: string,
) => Promise<T>;

const who = { docType: 'DNI', docNumber: '41234567', givenNames: 'Luis', lastNames: 'Ríos' };
const cm = (lengthCm: number, widthCm: number, heightCm: number) => ({ lengthCm, widthCm, heightCm });
const goods = (kind: string, description: string, unitWeightKg: string, dimensions: object) => ({
  kind,
  description,
  quantity: 1,
  unitWeightKg,
  dimensions,
  goodsCategoryId: null,
  priceClassCode: null,
  vehicle: null,
});
export const CARGO = {
  truck: (plate: string) => ({
    ...goods('TRUCK', 'Camión', '18000', cm(950, 250, 340)),
    priceClassCode: 'CAMION',
    vehicle: { plate, brand: 'Volvo', model: 'FH', color: 'Rojo', vin: null, ownershipCard: null },
  }),
  excavator: () => goods('HEAVY_MACHINERY', 'Excavadora sobre orugas', '22000', cm(980, 290, 310)),
  sack: (kg: string) => goods('GENERAL', 'Fardo de arroz', kg, cm(100, 50, 40)),
};

/** Un pedido registrado, cotizado, aceptado y contratado: pagado en efectivo, o por cobrar en destino. */
export async function contractOrder(
  call: Call,
  at: { channel: string; origin: string; destination: string },
  items: { vehicle: unknown }[],
  specialConditions: string | null = null,
  paymentMode: 'ORIGIN' | 'DESTINATION' = 'ORIGIN',
): Promise<{ id: string; label: string }> {
  const order = await call<{ id: string; label: string }>(
    'POST',
    'cargo-orders',
    {
      channelId: at.channel,
      originBranchId: at.origin,
      destinationBranchId: at.destination,
      sender: { ...who, phone: '987654321' },
      recipient: { ...who, phone: '987654321' },
      description: 'Pedido de otro cliente',
      specialConditions,
      declaredValue: null,
      items,
    },
    randomUUID(),
  );
  const desk = await call<{ rateTables: { id: string }[]; vehicleFares: { routeId: string }[] }>(
    'GET',
    'cargo-desk',
  );
  const how = {
    rateTableId: items.some((i) => i.vehicle === null) ? desk.rateTables[0]?.id : null,
    routeId: items.some((i) => i.vehicle !== null) ? desk.vehicleFares[0]?.routeId : null,
  };
  const path = `cargo-orders/${order.id}`;
  const { computedTotal } = await call<{ computedTotal: string }>('POST', `${path}/quotes/preview`, how);
  await call('POST', `${path}/quotes`, {
    ...how,
    expectedComputedTotal: computedTotal,
    finalTotal: null,
    overrideReason: null,
  });
  await call('POST', `${path}/quotes/1/accept`, {
    via: 'IN_PERSON',
    acceptedBy: who,
    expectedTotal: computedTotal,
  });
  await call(
    'POST',
    `${path}/contract`,
    {
      channelId: at.channel,
      expectedTotal: computedTotal,
      paymentMode,
      payments:
        paymentMode === 'DESTINATION'
          ? []
          : [{ method: 'CASH', walletBrand: null, amount: computedTotal, reference: null, provider: null }],
    },
    randomUUID(),
  );
  return order;
}
