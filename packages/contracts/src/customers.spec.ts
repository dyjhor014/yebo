import {
  CustomerInputSchema,
  CustomerSearchSchema,
  RevealRequestSchema,
  docNumberError,
  maskEmail,
  maskTail,
  normalizeDocNumber,
  normalizePhone,
} from './customers';

const base = {
  givenNames: '  Rosa   María ',
  lastNames: 'Pérez Ríos',
  docType: 'DNI',
  docNumber: '12 345-678',
  nationality: 'pe',
  sex: 'FEMALE',
  birthDate: '',
  phone: '987 654 321',
  emergencyPhone: null,
  email: ' Rosa.Perez@Correo.PE ',
};

describe('clientes', () => {
  it('normaliza el documento, los nombres, el teléfono y el correo', () => {
    const c = CustomerInputSchema.parse(base);
    expect(c).toMatchObject({
      givenNames: 'Rosa María',
      docNumber: '12345678',
      nationality: 'PE',
      birthDate: null,
      phone: '+51987654321',
      email: 'rosa.perez@correo.pe',
    });
  });

  it('valida el formato de cada tipo de documento', () => {
    expect(docNumberError('DNI', '1234567')).toBe('DNI: 8 dígitos');
    expect(docNumberError('DNI', '12345678')).toBeNull();
    expect(docNumberError('PASSPORT', 'AB12')).toBe('Pasaporte: de 6 a 12 letras o dígitos');
    expect(docNumberError('BIRTH_CERT', '2024-0001')).toBe(
      'Partida de nacimiento: de 4 a 20 letras o dígitos',
    );
    expect(docNumberError('BIRTH_CERT', normalizeDocNumber('2024-0001'))).toBeNull();
    expect(CustomerInputSchema.safeParse({ ...base, docNumber: '1234' }).success).toBe(false);
    expect(CustomerInputSchema.safeParse({ ...base, nationality: 'PER' }).success).toBe(false);
    expect(CustomerInputSchema.safeParse({ ...base, phone: '12' }).success).toBe(false);
  });

  it('enmascara sin revelar', () => {
    expect(maskTail('12345678')).toBe('****5678');
    expect(maskTail('+51987654321')).toBe('********4321');
    expect(maskEmail('rosa.perez@correo.pe')).toBe('r***@correo.pe');
    expect(normalizePhone('+1 (212) 555-0100')).toBe('+12125550100');
  });

  it('busca por documento completo o por nombre, no por ambos', () => {
    expect(CustomerSearchSchema.parse({ docType: 'DNI', docNumber: '12.345.678' }).docNumber).toBe(
      '12345678',
    );
    expect(CustomerSearchSchema.safeParse({ q: 'pe' }).success).toBe(true);
    expect(CustomerSearchSchema.safeParse({ docType: 'DNI' }).success).toBe(false);
    expect(CustomerSearchSchema.safeParse({ docType: 'DNI', docNumber: '12345678', q: 'pe' }).success).toBe(
      false,
    );
    expect(CustomerSearchSchema.safeParse({}).success).toBe(false);
  });

  it('revelar pide campos sin repetir y una finalidad', () => {
    expect(RevealRequestSchema.safeParse({ fields: ['docNumber', 'phone'], purpose: 'SALE' }).success).toBe(
      true,
    );
    expect(
      RevealRequestSchema.safeParse({ fields: ['docNumber', 'docNumber'], purpose: 'SALE' }).success,
    ).toBe(false);
    expect(RevealRequestSchema.safeParse({ fields: [], purpose: 'SALE' }).success).toBe(false);
  });
});
