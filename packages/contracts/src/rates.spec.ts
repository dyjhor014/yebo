import {
  RateDraftSchema,
  RateQuoteError,
  RateQuoteRequestSchema,
  computeRateQuote,
  type ParcelPackageInput,
  type RatePackage,
  type RateDraft,
  type RateRule,
} from './rates';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const FRAGIL = '00000000-0000-4000-8000-0000000000f1';

const rule = (over: Partial<RateRule> = {}): RateRule => ({
  id: 'general',
  originLocationId: null,
  destinationLocationId: null,
  goodsCategoryId: null,
  rangeFrom: '0.000000',
  rangeTo: null,
  pricePerKg: null,
  pricePerM3: null,
  pricePerPackage: null,
  fixedPrice: null,
  pricePerLinearM: null,
  minCharge: null,
  ...over,
});
const version = (over: Partial<RateDraft> & { rules: RateRule[] }) => ({
  chargeBasis: 'WEIGHT' as const,
  volumetricFactor: null,
  weightStep: '0.001' as const,
  volumeStep: '0.000001' as const,
  amountStep: '0.01' as const,
  minCharge: null,
  ...over,
});
const box = (
  weightKg: string,
  size: [number, number, number] | null = null,
  goodsCategoryId: string | null = null,
): ParcelPackageInput => ({
  weightKg,
  dimensions: size && { lengthCm: size[0], widthCm: size[1], heightCm: size[2] },
  goodsCategoryId,
});
const quote = (v: ReturnType<typeof version>, ...packages: RatePackage[]) =>
  computeRateQuote(v, { originLocationId: A, destinationLocationId: B, packages });
const failure = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof RateQuoteError) return [e.reason, e.index, e.goodsCategoryId];
    throw e;
  }
  return null;
};

describe('cálculo del tarifario (cifras a mano)', () => {
  it('peso: suma los bultos y sube al paso; el céntimo, al más cercano', () => {
    const v = version({ rules: [rule({ pricePerKg: '2.50' })] });
    // 3,2 + 1,25 = 4,45 kg × 2,50 = 11,125 → 11,13
    expect(quote(v, box('3.2'), box('1.25'))).toMatchObject({
      total: '11.13',
      lines: [{ packages: 2, weightKg: '4.450', billedKg: '4.450', billedM3: null, volumeM3: null }],
    });
    // Medio kilo: 4,45 → 4,5 × 2,50 = 11,25. Kilo entero: 5 × 2,50.
    expect(quote({ ...v, weightStep: '0.500' }, box('3.2'), box('1.25')).total).toBe('11.25');
    expect(quote({ ...v, weightStep: '1.000' }, box('3.2'), box('1.25')).total).toBe('12.50');
    // Ya está en el paso: no sube otro.
    expect(quote({ ...v, weightStep: '1.000' }, box('4')).total).toBe('10.00');
  });

  it('volumen: m³ exactos desde los centímetros; sin medidas, error con el bulto', () => {
    const v = version({ chargeBasis: 'VOLUME', rules: [rule({ pricePerM3: '300' })] });
    // 50×40×30 = 60 000 cm³ = 0,06 m³ × 300 = 18,00
    expect(quote(v, box('1', [50, 40, 30]))).toMatchObject({
      total: '18.00',
      lines: [{ billedM3: '0.060000', billedKg: null }],
    });
    // Al centésimo de m³: 0,065 → 0,07 × 300 = 21,00
    expect(
      quote({ ...v, volumeStep: '0.010000' }, box('1', [50, 40, 30]), box('1', [50, 10, 10])).total,
    ).toBe('21.00');
    expect(failure(() => quote(v, box('1', [1, 1, 1]), box('2')))).toEqual(['DIMENSIONS_REQUIRED', 1, null]);
  });

  it('el mayor de los dos: bulto por bulto, no sobre la suma', () => {
    const v = version({
      chargeBasis: 'GREATER_OF',
      volumetricFactor: 5000,
      rules: [rule({ pricePerKg: '2.00' })],
    });
    // Ligero y grande: 60 000 / 5000 = 12 kg. Pesado y chico: 20 kg frente a 0,2. Total 32 kg (sobre la suma serían 23).
    expect(quote(v, box('3', [50, 40, 30]), box('20', [10, 10, 10]))).toMatchObject({
      total: '64.00',
      lines: [{ weightKg: '23.000', billedKg: '32.000' }],
    });
    // El peso volumétrico sube al gramo: 1 cm³ / 3000 = 0,33 g → 1 g.
    expect(
      quote(
        { ...v, volumetricFactor: 3000, rules: [rule({ pricePerKg: '99999.99' })] },
        box('0.001', [1, 1, 4]),
      ).lines[0]?.billedKg,
    ).toBe('0.002');
  });

  it('la suma: kg y m³, cada uno con su precio', () => {
    const v = version({ chargeBasis: 'SUM', rules: [rule({ pricePerKg: '1.00', pricePerM3: '100.00' })] });
    expect(quote(v, box('10', [100, 50, 50])).total).toBe('35.00'); // 10 + 25
  });

  it('por bulto y monto fijo; el rango mira el peso', () => {
    const per = version({
      chargeBasis: 'PER_PACKAGE',
      rules: [
        rule({ id: 'chico', rangeTo: '5.000000', pricePerPackage: '8.00' }),
        rule({ id: 'grande', rangeFrom: '5.000000', pricePerPackage: '12.00' }),
      ],
    });
    expect(quote(per, box('2'), box('2')).total).toBe('16.00');
    // 5 kg justos ya son del siguiente rango.
    expect(quote(per, box('2.5'), box('2.5'))).toMatchObject({
      total: '24.00',
      lines: [{ ruleId: 'grande' }],
    });
    const fixed = version({ chargeBasis: 'FIXED', rules: [rule({ fixedPrice: '15' })] });
    expect(quote(fixed, box('1'), box('1'), box('1')).total).toBe('15.00');
  });

  it('mínimos: el de la regla en su línea y el del envío al final; después, el redondeo del total', () => {
    const v = version({
      minCharge: '10.00',
      amountStep: '0.50',
      rules: [
        rule({ pricePerKg: '1.00', minCharge: '3.00' }),
        rule({ id: 'fragil', goodsCategoryId: FRAGIL, pricePerKg: '2.00' }),
      ],
    });
    expect(quote(v, box('1'), box('2', null, FRAGIL))).toMatchObject({
      lines: [
        { ruleId: 'general', computed: '1.00', minApplied: true, amount: '3.00' },
        { ruleId: 'fragil', computed: '4.00', minApplied: false, amount: '4.00' },
      ],
      subtotal: '7.00',
      minApplied: true,
      total: '10.00',
    });
    // 11,25 → 11,50 (la mitad, hacia arriba); 11,24 → 11,00.
    expect(quote(v, box('11.25')).total).toBe('11.50');
    expect(quote(v, box('11.24')).total).toBe('11.00');
    // El redondeo no deja gratis un envío barato.
    expect(
      quote(version({ amountStep: '1.00', rules: [rule({ pricePerKg: '0.40' })] }), box('1')).total,
    ).toBe('1.00');
  });

  it('gana la regla más específica: par y categoría, par, categoría, general; el sentido importa', () => {
    const pair = { originLocationId: A, destinationLocationId: B };
    const rules = [
      rule({ id: 'g', pricePerKg: '1' }),
      rule({ id: 'c', goodsCategoryId: FRAGIL, pricePerKg: '1' }),
      rule({ id: 'p', ...pair, pricePerKg: '1', rangeTo: '10.000000' }),
      rule({ id: 'pc', ...pair, goodsCategoryId: FRAGIL, pricePerKg: '1', rangeTo: '2.000000' }),
    ];
    const v = version({ rules });
    const id = (...b: ParcelPackageInput[]) => quote(v, ...b).lines[0]?.ruleId;
    expect(id(box('1', null, FRAGIL))).toBe('pc');
    expect(id(box('3', null, FRAGIL))).toBe('p');
    expect(id(box('30', null, FRAGIL))).toBe('c');
    expect(id(box('3'))).toBe('p');
    expect(id(box('30'))).toBe('g');
    const back = computeRateQuote(v, { originLocationId: B, destinationLocationId: A, packages: [box('1')] });
    expect(back.lines[0]?.ruleId).toBe('g');
    expect(
      failure(() => quote(version({ rules: rules.filter((r) => r.id === 'pc') }), box('5', null, FRAGIL))),
    ).toEqual(['NO_RULE', null, FRAGIL]);
  });

  it('metro lineal (10.1): el largo de cada unidad por su cantidad, al paso; el rango mira los metros', () => {
    const v = version({ chargeBasis: 'LINEAR', rules: [rule({ pricePerLinearM: '120.00' })] });
    // Camión de 9,5 m: 9,50 × 120 = 1140,00.
    expect(quote(v, box('18000', [950, 250, 380]))).toMatchObject({
      total: '1140.00',
      lines: [{ packages: 1, billedLinearM: '9.50', billedKg: null, billedM3: null }],
    });
    // Tres cajas de 1,23 m en un renglón: 3,69 m; a medio metro, 4,00 m; al metro, 4,00 m.
    const crates = { ...box('80', [123, 100, 100]), quantity: 3 };
    expect(quote(v, crates).lines[0]).toMatchObject({
      packages: 3,
      weightKg: '240.000',
      billedLinearM: '3.69',
    });
    expect(quote({ ...v, linearStep: '0.50' }, crates).total).toBe('480.00');
    expect(quote({ ...v, linearStep: '1.00' }, crates).total).toBe('480.00');
    // Sin medidas no se cobra el largo.
    expect(failure(() => quote(v, box('5')))).toEqual(['DIMENSIONS_REQUIRED', 0, null]);
    // Rango en metros: hasta 5 m a 100, desde 5 m a 120.
    const ranged = version({
      chargeBasis: 'LINEAR',
      rules: [
        rule({ id: 'corto', rangeTo: '5', pricePerLinearM: '100.00' }),
        rule({ id: 'largo', rangeFrom: '5', pricePerLinearM: '120.00' }),
      ],
    });
    expect(quote(ranged, box('1', [499, 1, 1])).lines[0]?.ruleId).toBe('corto');
    expect(quote(ranged, box('1', [500, 1, 1])).lines[0]?.ruleId).toBe('largo');
  });

  it('cantidad (10.1): un renglón de N unidades vale lo mismo que N bultos iguales', () => {
    const bases = [
      version({ rules: [rule({ pricePerKg: '0.35' })] }),
      version({ chargeBasis: 'VOLUME', rules: [rule({ pricePerM3: '90.00' })] }),
      version({ chargeBasis: 'GREATER_OF', volumetricFactor: 5000, rules: [rule({ pricePerKg: '0.35' })] }),
      version({ chargeBasis: 'PER_PACKAGE', rules: [rule({ pricePerPackage: '4.00' })] }),
    ];
    const sack = box('50', [80, 50, 20]);
    for (const v of bases) {
      const one = quote(v, { ...sack, quantity: 40 });
      const many = quote(v, ...Array.from({ length: 40 }, () => sack));
      expect(one).toEqual(many);
    }
  });

  it('sin coma flotante: montos y volúmenes extremos exactos', () => {
    const v = version({ chargeBasis: 'VOLUME', rules: [rule({ pricePerM3: '99999.99' })] });
    // 100 bultos de 10×10×10 m = 100 000 m³ × 99 999,99
    const many = Array.from({ length: 100 }, () => box('1', [1000, 1000, 1000]));
    expect(quote(v, ...many).total).toBe('9999999000.00');
    const w = version({ rules: [rule({ pricePerKg: '0.10' })] });
    expect(quote(w, box('0.1'), box('0.2')).lines[0]?.weightKg).toBe('0.300');
  });
});

describe('borrador del tarifario', () => {
  const draft = (over: object = {}, rules: object[] = [{}]) =>
    RateDraftSchema.safeParse({
      ...version({ rules: [] }),
      ...over,
      rules: rules.map((r) => {
        const { id: _id, ...base } = rule({ pricePerKg: '2' });
        return { ...base, rangeFrom: '0', ...r };
      }),
    });
  const problems = (p: ReturnType<typeof draft>) =>
    p.success ? [] : p.error.issues.map((i) => i.path.join('.'));

  it('normaliza y acepta', () => {
    const ok = draft({}, [{ rangeTo: '5' }, { rangeFrom: '5' }]);
    expect(ok.success && ok.data.rules.map((r) => [r.rangeFrom, r.rangeTo, r.pricePerKg])).toEqual([
      ['0.000000', '5.000000', '2.00'],
      ['5.000000', null, '2.00'],
    ]);
  });

  it('el factor volumétrico, solo y siempre con el mayor de los dos', () => {
    expect(problems(draft({ chargeBasis: 'GREATER_OF' }))).toEqual(['volumetricFactor']);
    expect(problems(draft({ chargeBasis: 'GREATER_OF', volumetricFactor: 5000 }))).toEqual([]);
    expect(problems(draft({ volumetricFactor: 5000 }))).toEqual(['volumetricFactor']);
  });

  it('metro lineal: su precio y su paso; los demás criterios no lo llevan', () => {
    expect(problems(draft({ chargeBasis: 'LINEAR' }))).toEqual([
      'rules.0.pricePerKg',
      'rules.0.pricePerLinearM',
    ]);
    expect(problems(draft({ chargeBasis: 'LINEAR' }, [{ pricePerKg: null, pricePerLinearM: '80' }]))).toEqual(
      [],
    );
    expect(problems(draft({}, [{ pricePerLinearM: '80' }]))).toEqual(['rules.0.pricePerLinearM']);
    const parsed = draft({});
    expect(parsed.success && parsed.data.linearStep).toBe('0.01');
    expect(problems(draft({ linearStep: '0.25' }))).toEqual(['linearStep']);
  });

  it('precios del criterio, pares completos y rangos que no se cruzan', () => {
    expect(problems(draft({ chargeBasis: 'SUM' }))).toEqual(['rules.0.pricePerM3']);
    expect(problems(draft({}, [{ fixedPrice: '1' }]))).toEqual(['rules.0.fixedPrice']);
    expect(problems(draft({}, [{ originLocationId: A }]))).toEqual(['rules.0.originLocationId']);
    expect(problems(draft({}, [{ originLocationId: A, destinationLocationId: A }]))).toEqual([
      'rules.0.destinationLocationId',
    ]);
    expect(problems(draft({}, [{ rangeFrom: '5', rangeTo: '5' }]))).toEqual(['rules.0.rangeTo']);
    expect(problems(draft({}, [{ rangeTo: '5.1' }, { rangeFrom: '5' }]))).toEqual(['rules.1.rangeFrom']);
    expect(problems(draft({}, [{ rangeFrom: '7' }, {}]))).toEqual(['rules.0.rangeFrom']);
    // El mismo rango en otra categoría no se cruza.
    expect(problems(draft({}, [{}, { goodsCategoryId: FRAGIL }]))).toEqual([]);
    expect(problems(draft({}, [{ pricePerKg: '0.00' }]))).toEqual(['rules.0.pricePerKg']);
    expect(problems(draft({}, []))).toEqual(['rules']);
  });

  it('cotización: bultos con peso, origen y destino distintos', () => {
    const q = (over: object) =>
      RateQuoteRequestSchema.safeParse({
        originLocationId: A,
        destinationLocationId: B,
        packages: [box('1')],
        ...over,
      }).success;
    expect(q({})).toBe(true);
    expect(q({ destinationLocationId: A })).toBe(false);
    expect(q({ packages: [box('0')] })).toBe(false);
    expect(q({ packages: [box('1.2345')] })).toBe(false);
    expect(q({ packages: [] })).toBe(false);
    expect(q({ packages: [box('1', [0, 1, 1])] })).toBe(false);
  });
});
