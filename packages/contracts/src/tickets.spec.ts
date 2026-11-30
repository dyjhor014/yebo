import { PaymentInputSchema } from './sales';
import { ConfirmBookingRequestSchema, TicketQrPayloadSchema } from './tickets';

const pay = (over: object = {}) => ({
  method: 'CASH',
  walletBrand: null,
  amount: '120',
  reference: null,
  provider: null,
  ...over,
});
const ID = '0190a5f2-8c1e-7d3a-9b4f-2a6c8e0d1f35';

describe('Contrato de la confirmación y los boletos (Fase 8.3)', () => {
  it('pago: monto positivo normalizado; efectivo sin referencia; los demás medios, con referencia', () => {
    expect(PaymentInputSchema.parse(pay()).amount).toBe('120.00');
    expect(PaymentInputSchema.safeParse(pay({ amount: '0' })).success).toBe(false);
    expect(PaymentInputSchema.safeParse(pay({ amount: '-5' })).success).toBe(false);
    expect(PaymentInputSchema.safeParse(pay({ amount: '10.555' })).success).toBe(false);
    expect(PaymentInputSchema.safeParse(pay({ method: 'CARD' })).success).toBe(false);
    expect(PaymentInputSchema.safeParse(pay({ method: 'CARD', reference: 'VOUCHER-001' })).success).toBe(
      true,
    );
    expect(PaymentInputSchema.safeParse(pay({ method: 'BANK_TRANSFER', reference: '  ' })).success).toBe(
      false,
    );
  });

  it('pago: la billetera lleva su marca y solo ella; la pasarela, su proveedor y solo ella', () => {
    expect(PaymentInputSchema.safeParse(pay({ method: 'WALLET', reference: '123' })).success).toBe(false);
    expect(
      PaymentInputSchema.safeParse(pay({ method: 'WALLET', walletBrand: 'YAPE', reference: '123' })).success,
    ).toBe(true);
    expect(PaymentInputSchema.safeParse(pay({ walletBrand: 'PLIN' })).success).toBe(false);
    expect(PaymentInputSchema.safeParse(pay({ method: 'GATEWAY', reference: 'ch_1' })).success).toBe(false);
    expect(
      PaymentInputSchema.safeParse(pay({ method: 'GATEWAY', reference: 'ch_1', provider: 'niubiz' })).success,
    ).toBe(true);
    expect(PaymentInputSchema.safeParse(pay({ provider: 'niubiz' })).success).toBe(false);
    expect(
      PaymentInputSchema.safeParse(pay({ method: 'GATEWAY', reference: 'ch_1', provider: 'Niubiz SA' }))
        .success,
    ).toBe(false);
  });

  it('confirmar: hasta 5 pagos; un descuento por pasajero, con monto positivo y motivo', () => {
    const ok = { payments: [pay()], discounts: [] };
    expect(ConfirmBookingRequestSchema.safeParse(ok).success).toBe(true);
    expect(ConfirmBookingRequestSchema.safeParse({ payments: [], discounts: [] }).success).toBe(true);
    expect(
      ConfirmBookingRequestSchema.safeParse({
        payments: Array.from({ length: 6 }, () => pay()),
        discounts: [],
      }).success,
    ).toBe(false);
    const discount = { itemId: ID, amount: '10', reason: 'Convenio con el colegio' };
    expect(ConfirmBookingRequestSchema.safeParse({ ...ok, discounts: [discount] }).success).toBe(true);
    expect(ConfirmBookingRequestSchema.safeParse({ ...ok, discounts: [discount, discount] }).success).toBe(
      false,
    );
    expect(
      ConfirmBookingRequestSchema.safeParse({ ...ok, discounts: [{ ...discount, reason: 'no' }] }).success,
    ).toBe(false);
    expect(
      ConfirmBookingRequestSchema.safeParse({ ...ok, discounts: [{ ...discount, amount: '0' }] }).success,
    ).toBe(false);
    expect(ConfirmBookingRequestSchema.safeParse({ ...ok, extra: true }).success).toBe(false);
  });

  it('carga del QR: versión 1, identificadores UUID, código de 10 caracteres sin 0, O, 1 ni I', () => {
    const payload = { v: 1, t: ID, k: ID, i: ID, c: 'ABCDEFGH23', r: ID, o: 0, d: 2 };
    expect(TicketQrPayloadSchema.safeParse(payload).success).toBe(true);
    expect(TicketQrPayloadSchema.safeParse({ ...payload, v: 2 }).success).toBe(false);
    expect(TicketQrPayloadSchema.safeParse({ ...payload, c: 'ABCDEFGH10' }).success).toBe(false);
    expect(TicketQrPayloadSchema.safeParse({ ...payload, t: 'otra' }).success).toBe(false);
    expect(TicketQrPayloadSchema.safeParse({ ...payload, x: 1 }).success).toBe(false);
  });
});
