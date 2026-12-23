import type { RateVersion } from '@yebo/contracts';
import {
  basesOf,
  buildDraft,
  formOf,
  newForm,
  newRule,
  pairLabel,
  plain,
  rangeLabel,
  ruleError,
  trimZeros,
  type RateForm,
} from './rate-draft';

const A = '01890a5d-ac96-7cc4-8d3f-000000000001';
const B = '01890a5d-ac96-7cc4-8d3f-000000000002';
const rule = (over: Partial<ReturnType<typeof newRule>> = {}, kg = '2,5') => {
  const r = newRule();
  return { ...r, prices: { ...r.prices, pricePerKg: kg }, ...over };
};
const form = (over: Partial<RateForm> = {}): RateForm => ({ ...newForm(), rules: [rule()], ...over });

describe('borrador del tarifario (9.6a)', () => {
  it('lo escrito a mano pasa al contrato', () => {
    expect([
      plain(' 1 250,5 '),
      plain(''),
      trimZeros('0.500000'),
      trimZeros('10'),
      trimZeros('0.000000'),
    ]).toEqual(['1250.5', '', '0.5', '10', '0']);
    const r = buildDraft(
      form({ min: '10', rules: [rule({ origin: A, destination: B, from: '', to: '50', min: '8' })] }),
    );
    expect(r).toMatchObject({
      ok: true,
      draft: {
        chargeBasis: 'WEIGHT',
        volumetricFactor: null,
        minCharge: '10.00',
        rules: [
          {
            originLocationId: A,
            destinationLocationId: B,
            goodsCategoryId: null,
            rangeFrom: '0.000000',
            rangeTo: '50.000000',
            pricePerKg: '2.50',
            fixedPrice: null,
            minCharge: '8.00',
          },
        ],
      },
    });
  });

  it('al cambiar la forma de cobro se envían solo sus precios, y el factor solo con «mayor»', () => {
    const r = rule({
      prices: {
        pricePerKg: '2.5',
        pricePerM3: '',
        pricePerPackage: '',
        fixedPrice: '15',
        pricePerLinearM: '',
      },
    });
    const fixed = buildDraft(form({ basis: 'FIXED', factor: '6000', rules: [r] }));
    expect(fixed).toMatchObject({
      ok: true,
      draft: { volumetricFactor: null, rules: [{ pricePerKg: null, fixedPrice: '15.00' }] },
    });
    expect(buildDraft(form({ basis: 'GREATER_OF', factor: '6000' }))).toMatchObject({
      ok: true,
      draft: { volumetricFactor: 6000 },
    });
  });

  it('dice qué falta y en qué regla', () => {
    expect(buildDraft(form({ rules: [] }))).toMatchObject({
      ok: false,
      rule: null,
      message: 'Agrega al menos una regla',
    });
    expect(buildDraft(form({ rules: [rule(), rule({ origin: A, destination: B }, '')] }))).toMatchObject({
      ok: false,
      rule: 1,
      field: 'pricePerKg',
      message: 'Falta el precio',
    });
    expect(buildDraft(form({ basis: 'GREATER_OF' }))).toMatchObject({
      rule: null,
      field: 'volumetricFactor',
    });
    for (const factor of ['50', 'mil', '6000.5'])
      expect(buildDraft(form({ basis: 'GREATER_OF', factor }))).toMatchObject({
        message: 'El factor volumétrico es un entero de 100 a 100 000 cm³ por kg',
      });
  });

  it('una regla se revisa sola, con las demás solo para los rangos que se cruzan', () => {
    const first = rule({ from: '0', to: '50' });
    const f = form({ rules: [first, rule({ origin: A, destination: B }, '')] });
    expect(ruleError(rule({ from: '50' }), f)).toBeNull();
    expect(ruleError(rule({ from: '20', to: '30' }), f)).toBe('El rango se cruza con el de otra regla igual');
    expect(ruleError({ ...first, to: '80' }, f)).toBeNull();
    // Otro par u otro precio pendiente en una igual (cambió la forma de cobro) no estorban.
    const pairRule = rule({ origin: A, destination: B });
    expect(ruleError(rule(), form({ rules: [pairRule] }))).toBeNull();
    expect(
      ruleError(
        rule({ origin: A, destination: B, from: '60' }),
        form({ rules: [rule({ origin: B, destination: A })] }),
      ),
    ).toBeNull();
    expect(ruleError(rule({ from: '50' }), form({ rules: [rule({ to: '50', min: 'x' }, '')] }))).toBeNull();
    // Empieza antes y tapa a otra: el aviso es de la otra, pero el problema es esta.
    const later = form({ rules: [rule({ from: '10' })] });
    expect(ruleError(rule({ from: '0', to: '20' }), later)).toBe(
      'El rango se cruza con el de otra regla igual',
    );
    expect(ruleError(rule({ origin: A }), form({ rules: [] }))).toBe(
      'Indica el origen y el destino, o ninguno (todos los pares)',
    );
    expect(ruleError(rule(), form({ basis: 'GREATER_OF', rules: [] }))).toBeNull();
    expect(ruleError(rule(), form({ min: 'x', rules: [] }))).toBeNull();
    expect(ruleError(rule({}, ''), form({ rules: [] }))).toBe('Falta el precio');
  });

  it('lo guardado vuelve como se escribe', () => {
    const v: RateVersion = {
      id: 'v',
      version: 3,
      revision: 2,
      phase: 'DRAFT',
      chargeBasis: 'GREATER_OF',
      validFrom: null,
      publishedAt: null,
      volumetricFactor: 6000,
      weightStep: '0.500',
      volumeStep: '0.000001',
      amountStep: '0.10',
      linearStep: '0.01',
      minCharge: null,
      rules: [
        {
          id: 'r',
          originLocationId: A,
          destinationLocationId: B,
          goodsCategoryId: null,
          rangeFrom: '0.500000',
          rangeTo: '50.000000',
          pricePerKg: '2.50',
          pricePerM3: null,
          pricePerPackage: null,
          fixedPrice: null,
          pricePerLinearM: null,
          minCharge: '10.00',
        },
      ],
    };
    const f = formOf(v);
    expect(f).toMatchObject({ factor: '6000', min: '', weightStep: '0.500' });
    expect(f.rules[0]).toMatchObject({ origin: A, from: '0.5', to: '50', min: '10.00' });
    const open = formOf({ ...v, rules: v.rules.map((r) => ({ ...r, rangeTo: null })) });
    expect(open.rules[0]?.to).toBe('');
    expect(buildDraft(f)).toMatchObject({ ok: true, draft: { rules: [{ rangeFrom: '0.500000' }] } });
  });

  it('etiquetas de par y rango', () => {
    const places = new Map([[A, 'Pucallpa']]);
    expect(pairLabel({ origin: '', destination: '' }, places)).toBe('Todos los pares');
    expect(pairLabel({ origin: A, destination: B }, places)).toBe('Pucallpa → Ubicación archivada');
    expect(pairLabel({ origin: A, destination: '' }, places)).toBe('Pucallpa → …');
    expect([
      rangeLabel({ from: '', to: '' }, 'kg'),
      rangeLabel({ from: '50', to: '' }, 'kg'),
      rangeLabel({ from: '0', to: '0,5' }, 'm³'),
    ]).toEqual(['Todo', 'Desde 50 kg', '0 a 0.5 m³']);
  });

  it('carga (10.5e): el metro lineal es solo suyo; su precio y su paso van y vuelven', () => {
    expect([basesOf('CARGO').includes('LINEAR'), basesOf('PARCEL').includes('LINEAR')]).toEqual([
      true,
      false,
    ]);
    expect(basesOf('PARCEL')).toHaveLength(basesOf('CARGO').length - 1);
    const r = newRule();
    const written = form({
      basis: 'LINEAR',
      linearStep: '0.50',
      rules: [{ ...r, prices: { ...r.prices, pricePerKg: '9', pricePerLinearM: '120,5' } }],
    });
    const built = buildDraft(written);
    if (!built.ok) throw new Error(built.message);
    expect(built.draft).toMatchObject({
      chargeBasis: 'LINEAR',
      linearStep: '0.50',
      rules: [{ pricePerLinearM: '120.50', pricePerKg: null }],
    });
    const saved = {
      ...built.draft,
      id: 'v',
      version: 1,
      revision: 1,
      phase: 'DRAFT',
      validFrom: null,
      publishedAt: null,
      rules: built.draft.rules.map((x) => ({ ...x, id: 'r' })),
    } as RateVersion;
    const back = formOf(saved);
    expect([back.linearStep, back.rules[0]?.prices.pricePerLinearM]).toEqual(['0.50', '120.50']);
    expect(ruleError({ ...r, prices: { ...r.prices, pricePerKg: '9' } }, written)).toBe('Falta el precio');
  });
});
