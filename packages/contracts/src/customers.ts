import { z } from 'zod';

/**
 * Fase 8.1 · Clientes y datos personales (data-dictionary §6; security §4–5; F8-Q3 y F8-Q4).
 * - Un cliente es de la empresa (titular del banco de datos, Ley N.º 29733); nunca hay un directorio global.
 * - El número de documento, el teléfono, el teléfono de emergencia y el correo se guardan cifrados (AES-256-GCM) con
 *   un índice ciego (HMAC) para buscar por igualdad. La API los devuelve **enmascarados**; verlos completos exige
 *   `customers.pii.read` y cada revelación queda registrada.
 * - Los consentimientos solo se piden para finalidades con base legal «consentimiento» (p. ej., la marca de gestante,
 *   un dato de salud y por tanto sensible: consentimiento por escrito, DS 016-2024-JUS).
 */

/** Tipos de documento de identidad. `BIRTH_CERT` (partida de nacimiento) es para menores sin DNI. */
export const DOC_TYPES = ['DNI', 'CE', 'PASSPORT', 'CPP', 'BIRTH_CERT'] as const;
export const DocTypeSchema = z.enum(DOC_TYPES);
export type DocType = z.infer<typeof DocTypeSchema>;

export const DOC_TYPE_NAME: Record<DocType, string> = {
  DNI: 'DNI',
  CE: 'Carné de extranjería',
  PASSPORT: 'Pasaporte',
  CPP: 'Carné de permiso temporal de permanencia',
  BIRTH_CERT: 'Partida de nacimiento',
};

/** Formato de cada documento, ya normalizado (sin espacios ni guiones y en mayúsculas). */
const DOC_FORMAT: Record<DocType, { re: RegExp; hint: string }> = {
  DNI: { re: /^\d{8}$/, hint: '8 dígitos' },
  CE: { re: /^[A-Z0-9]{8,12}$/, hint: 'de 8 a 12 letras o dígitos' },
  PASSPORT: { re: /^[A-Z0-9]{6,12}$/, hint: 'de 6 a 12 letras o dígitos' },
  CPP: { re: /^[A-Z0-9]{8,12}$/, hint: 'de 8 a 12 letras o dígitos' },
  BIRTH_CERT: { re: /^[A-Z0-9]{4,20}$/, hint: 'de 4 a 20 letras o dígitos' },
};

/** «12 345-678 » → «12345678»: el documento se compara y se indexa siempre así. */
export const normalizeDocNumber = (raw: string): string => raw.replace(/[\s.-]/g, '').toUpperCase();

export function docNumberError(type: DocType, normalized: string): string | null {
  const f = DOC_FORMAT[type];
  return f.re.test(normalized) ? null : `${DOC_TYPE_NAME[type]}: ${f.hint}`;
}

/** «+51 987 654 321» → «+51987654321». Un número peruano de 9 dígitos sin prefijo recibe +51. */
export const normalizePhone = (raw: string): string => {
  const digits = raw.replace(/[^\d+]/g, '');
  if (/^9\d{8}$/.test(digits)) return `+51${digits}`;
  return digits.startsWith('+') ? digits : `+${digits}`;
};

export const normalizeEmail = (raw: string): string => raw.trim().toLowerCase();

/** Enmascarado para mostrar sin revelar: los últimos 4 caracteres (`****5678`). */
export const maskTail = (value: string, visible = 4): string =>
  `${'*'.repeat(Math.max(4, value.length - visible))}${value.slice(-visible)}`;

/** `rosa.gerencia@correo.pe` → `r***@correo.pe`. */
export const maskEmail = (email: string): string => {
  const [user = '', domain = ''] = email.split('@');
  return `${user.slice(0, 1)}***@${domain}`;
};

export const SEXES = ['FEMALE', 'MALE'] as const;
export const SexSchema = z.enum(SEXES);
export type Sex = z.infer<typeof SexSchema>;

export const PersonNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .transform((v) => v.replace(/\s+/g, ' '));
const OptionalText = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), schema.nullable());

export const PhoneSchema = z
  .string()
  .trim()
  .transform(normalizePhone)
  .refine((v) => /^\+\d{8,15}$/.test(v), 'Teléfono no válido: de 8 a 15 dígitos, con el prefijo del país');
const EmailSchema = z.string().trim().max(254).transform(normalizeEmail).pipe(z.email('Correo no válido'));

/** Nacionalidad: código ISO 3166-1 alfa-2 (PE, VE, CO…). */
export const NationalitySchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{2}$/, 'Nacionalidad: código de país de 2 letras (PE, VE, CO…)');

const customerFields = {
  givenNames: PersonNameSchema,
  lastNames: PersonNameSchema,
  docType: DocTypeSchema,
  docNumber: z.string().trim().min(1).max(40).transform(normalizeDocNumber),
  nationality: NationalitySchema,
  sex: SexSchema,
  /** Opcional (F8-Q3): si se registra, la edad del pasajero se calcula a la fecha del viaje. */
  birthDate: OptionalText(z.iso.date()),
  phone: OptionalText(PhoneSchema),
  emergencyPhone: OptionalText(PhoneSchema),
  email: OptionalText(EmailSchema),
};

const docRule = (c: { docType: DocType; docNumber: string }, ctx: z.RefinementCtx) => {
  const error = docNumberError(c.docType, c.docNumber);
  if (error) ctx.addIssue({ code: 'custom', message: error, path: ['docNumber'] });
};

export const CustomerInputSchema = z.object(customerFields).strict().superRefine(docRule);
export type CustomerInput = z.infer<typeof CustomerInputSchema>;

/** Búsqueda exacta por documento (índice ciego) o por nombre (empieza por, en nombres o apellidos). */
export const CustomerSearchSchema = z
  .object({
    docType: DocTypeSchema.optional(),
    docNumber: z.string().trim().max(40).transform(normalizeDocNumber).optional(),
    q: z.string().trim().min(2).max(80).optional(),
  })
  .strict()
  .superRefine((s, ctx) => {
    const byDoc = s.docType !== undefined || s.docNumber !== undefined;
    if (byDoc && (s.docType === undefined || !s.docNumber)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Indica el tipo y el número de documento',
        path: ['docNumber'],
      });
    }
    if (byDoc === (s.q !== undefined)) {
      ctx.addIssue({ code: 'custom', message: 'Busca por documento o por nombre', path: ['q'] });
    }
  });
export type CustomerSearch = z.infer<typeof CustomerSearchSchema>;

/** Un cliente tal como lo devuelve la API: los datos protegidos, enmascarados. */
export const CustomerSchema = z.object({
  id: z.string(),
  givenNames: z.string(),
  lastNames: z.string(),
  docType: DocTypeSchema,
  docNumberMasked: z.string(),
  nationality: z.string(),
  sex: SexSchema,
  birthDate: z.string().nullable(),
  phoneMasked: z.string().nullable(),
  emergencyPhoneMasked: z.string().nullable(),
  emailMasked: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Customer = z.infer<typeof CustomerSchema>;

export const CustomersResponseSchema = z.object({ customers: z.array(CustomerSchema) });
export type CustomersResponse = z.infer<typeof CustomersResponseSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Revelación (customers.pii.read), registrada en personal_data_access_logs
// ---------------------------------------------------------------------------------------------------------------

export const PII_FIELDS = ['docNumber', 'phone', 'emergencyPhone', 'email'] as const;
export const PiiFieldSchema = z.enum(PII_FIELDS);
export type PiiField = z.infer<typeof PiiFieldSchema>;

/** Para qué se revela: queda en el registro de acceso. */
export const ACCESS_PURPOSES = ['SALE', 'BOARDING', 'MANIFEST', 'CUSTOMER_SERVICE', 'DATA_REQUEST'] as const;
export const AccessPurposeSchema = z.enum(ACCESS_PURPOSES);
export type AccessPurpose = z.infer<typeof AccessPurposeSchema>;

export const RevealRequestSchema = z
  .object({
    fields: z
      .array(PiiFieldSchema)
      .min(1)
      .max(PII_FIELDS.length)
      .refine((f) => new Set(f).size === f.length, 'Campos repetidos'),
    purpose: AccessPurposeSchema,
  })
  .strict();
export type RevealRequest = z.infer<typeof RevealRequestSchema>;

/** Solo los campos pedidos; null si el cliente no tiene ese dato. */
export const RevealResponseSchema = z.object({
  docNumber: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  emergencyPhone: z.string().nullable().optional(),
  email: z.string().nullable().optional(),
});
export type RevealResponse = z.infer<typeof RevealResponseSchema>;

export const AccessLogEntrySchema = z.object({
  /** `care`: la lista de atención del embarque (8.5). */
  field: z.enum([...PII_FIELDS, 'care']),
  purpose: AccessPurposeSchema,
  actor: z.object({
    kind: z.enum(['MEMBERSHIP', 'PLATFORM_USER']),
    id: z.string(),
    name: z.string().nullable(),
  }),
  accessedAt: z.string(),
});
export const AccessLogResponseSchema = z.object({ entries: z.array(AccessLogEntrySchema) });
export type AccessLogResponse = z.infer<typeof AccessLogResponseSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Finalidades y consentimientos (Ley 29733)
// ---------------------------------------------------------------------------------------------------------------

export const LegalBasisSchema = z.enum(['CONTRACT', 'LEGAL_OBLIGATION', 'CONSENT', 'LEGITIMATE_INTEREST']);
export type LegalBasis = z.infer<typeof LegalBasisSchema>;

export const DataPurposeSchema = z.object({
  code: z.string(),
  name: z.string(),
  description: z.string(),
  legalBasis: LegalBasisSchema,
  /** Trata datos sensibles (salud): el consentimiento es por escrito. */
  sensitive: z.boolean(),
  /** Versión vigente del texto que se muestra al pedir el consentimiento. */
  consentText: z.string().nullable(),
  consentTextVersion: z.string().nullable(),
});
export type DataPurpose = z.infer<typeof DataPurposeSchema>;

export const DataPurposesResponseSchema = z.object({ purposes: z.array(DataPurposeSchema) });
export type DataPurposesResponse = z.infer<typeof DataPurposesResponseSchema>;

export const ConsentChannelSchema = z.enum(['COUNTER', 'AGENCY', 'ONLINE']);
export type ConsentChannel = z.infer<typeof ConsentChannelSchema>;

/**
 * Registrar un consentimiento: la finalidad (con base legal «consentimiento») y la versión del texto que la persona
 * aceptó. Para un dato sensible, `writtenAcceptance` confirma que firmó o marcó la aceptación por escrito.
 */
export const GrantConsentRequestSchema = z
  .object({
    purposeCode: z.string().trim().min(2).max(60),
    textVersion: z.string().trim().min(1).max(20),
    channel: ConsentChannelSchema,
    writtenAcceptance: z.boolean(),
  })
  .strict();
export type GrantConsentRequest = z.infer<typeof GrantConsentRequestSchema>;

export const ConsentSchema = z.object({
  id: z.string(),
  purposeCode: z.string(),
  textVersion: z.string(),
  channel: ConsentChannelSchema,
  grantedAt: z.string(),
  revokedAt: z.string().nullable(),
});
export type Consent = z.infer<typeof ConsentSchema>;

export const ConsentsResponseSchema = z.object({ consents: z.array(ConsentSchema) });
export type ConsentsResponse = z.infer<typeof ConsentsResponseSchema>;
