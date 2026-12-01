import {
  AuthorizePickupRequestSchema,
  DeliverRequestSchema,
  DeliverySettingsSchema,
  PartyDocumentSchema,
  ResetPinRequestSchema,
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
    const s = { requireRecipientIdOnDelivery: true, deliveryPinOperatorLimit: 5, pinResetFourEyes: true };
    expect(ok(DeliverySettingsSchema, s)).toBe(true);
    for (const n of [4, 51, 5.5]) {
      expect(ok(DeliverySettingsSchema, { ...s, deliveryPinOperatorLimit: n })).toBe(false);
    }
  });
});
