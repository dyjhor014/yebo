import {
  AuthorizePickupRequestSchema,
  DeliverRequestSchema,
  DeliverySettingsSchema,
  ExceptionalRequestSchema,
  ExceptionsQuerySchema,
  PartyDocumentSchema,
  ResetPinRequestSchema,
  ReturnRequestSchema,
} from './index';

const ok = (schema: { safeParse: (v: unknown) => { success: boolean } }, v: unknown) =>
  schema.safeParse(v).success;
const person = { docType: 'DNI', docNumber: '11 112-222', givenNames: 'Luis', lastNames: 'Vela' };
const sender = { docType: 'RUC', docNumber: '20100070970' };

describe('Fase 9.4a · entrega', () => {
  it('recoge una persona: nunca con RUC ni con partida; el documento se normaliza', () => {
    const d = { pin: '0042', receiver: person, notes: ' ' };
    const parsed = DeliverRequestSchema.parse(d);
    expect([parsed.receiver.docNumber, parsed.notes, parsed.pin]).toEqual(['11112222', null, '0042']);
    for (const bad of [
      { pin: 42 },
      { pin: '42' },
      { receiver: { ...person, ...sender } },
      { receiver: { ...person, docType: 'BIRTH_CERT', docNumber: 'ABCD1234' } },
      { receiver: { ...person, docNumber: '1' } },
      { receiver: { ...person, lastNames: null } },
    ]) {
      expect(ok(DeliverRequestSchema, { ...d, ...bad })).toBe(false);
    }
  });

  it('el remitente se identifica con su documento, también con RUC válido', () => {
    expect(ok(PartyDocumentSchema, sender)).toBe(true);
    expect(ok(PartyDocumentSchema, { ...sender, docNumber: '20100070971' })).toBe(false);
    expect(ok(AuthorizePickupRequestSchema, { sender, person })).toBe(true);
    expect(ok(AuthorizePickupRequestSchema, { sender, person: { ...person, ...sender } })).toBe(false);
    const r = { sender, pin: '0001', reason: 'La olvidó', authorizationId: null };
    expect(ok(ResetPinRequestSchema, r)).toBe(true);
    for (const bad of [{ pin: null }, { pin: '12345' }, { reason: 'x' }, { authorizationId: 'x' }]) {
      expect(ok(ResetPinRequestSchema, { ...r, ...bad })).toBe(false);
    }
  });

  it('ajustes en su rango', () => {
    const s = {
      requireRecipientIdOnDelivery: true,
      deliveryPinOperatorLimit: 5,
      pinResetFourEyes: true,
      exceptionalDeliveryEnabled: true,
      exceptionalDeliverySecondApprovalThreshold: '500',
      exceptionalDeliveryRequiredEvidence: ['PHOTO'],
      uncollectedDays: 1,
    };
    expect(ok(DeliverySettingsSchema, s)).toBe(true);
    for (const n of [4, 51, 5.5]) {
      expect(ok(DeliverySettingsSchema, { ...s, deliveryPinOperatorLimit: n })).toBe(false);
    }
    for (const bad of [
      { exceptionalDeliverySecondApprovalThreshold: '0' },
      { exceptionalDeliveryRequiredEvidence: ['PHOTO', 'PHOTO'] },
      { exceptionalDeliveryRequiredEvidence: ['X'] },
      { uncollectedDays: 0 },
      { uncollectedDays: 366 },
    ]) {
      expect(ok(DeliverySettingsSchema, { ...s, ...bad })).toBe(false);
    }
  });

  it('9.4b: el motivo excepcional se explica, se devuelve a una persona y el reporte abarca hasta 92 días', () => {
    const r = { reasonCode: 'OTHER', reason: 'x'.repeat(20), receiver: person };
    expect(ok(ExceptionalRequestSchema, r)).toBe(true);
    for (const bad of [
      { reason: `${'x'.repeat(19)}   ` },
      { reason: 'x'.repeat(301) },
      { reasonCode: 'X' },
    ]) {
      expect(ok(ExceptionalRequestSchema, { ...r, ...bad })).toBe(false);
    }
    const back = { sender, receiver: person, reason: 'La pidió' };
    expect(ok(ReturnRequestSchema, back)).toBe(true);
    expect(ok(ReturnRequestSchema, { ...back, receiver: { ...person, ...sender } })).toBe(false);
    const q = (from: string, to: string) => ok(ExceptionsQuerySchema, { from, to });
    expect([
      q('2026-01-01', '2026-04-02'),
      q('2026-01-01', '2026-04-03'),
      q('2026-01-02', '2026-01-01'),
    ]).toEqual([true, false, false]);
  });
});
