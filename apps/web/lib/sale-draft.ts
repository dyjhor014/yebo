import {
  ADULT_AGE,
  INFANT_MAX_AGE,
  ageOn,
  needsTravelAuthorization,
  type BookingPlace,
  type CompanionRelationship,
  type CreateBookingRequest,
  type CustomerInput,
  type DeskBoard,
  type DeskPlace,
  type DocType,
  type InfantRelationship,
  type SalePaymentMethod,
  type Sex,
  type TravelAuthorizationKind,
  type WalletBrand,
} from '@yebo/contracts';

/** Borrador de la venta en el mostrador (Fase 8.6a): lo que se escribe en el formulario y cómo se vuelve petición. */

export type PersonDraft = {
  docType: DocType;
  docNumber: string;
  givenNames: string;
  lastNames: string;
  nationality: string;
  sex: Sex | '';
  birthDate: string;
  /** Solo si no hay fecha de nacimiento. */
  age: string;
  phone: string;
  emergencyPhone: string;
  email: string;
};

export type PassengerDraft = {
  person: PersonDraft;
  companion: CompanionRelationship;
  companionName: string;
  authKind: TravelAuthorizationKind;
  authNumber: string;
  authIssuer: string;
  authDate: string;
  infant: { person: PersonDraft; relationship: InfantRelationship } | null;
  pregnant: boolean;
  medicalCertificate: boolean;
  careAccepted: boolean;
};

export const emptyPerson = (): PersonDraft => ({
  docType: 'DNI',
  docNumber: '',
  givenNames: '',
  lastNames: '',
  nationality: 'PE',
  sex: '',
  birthDate: '',
  age: '',
  phone: '',
  emergencyPhone: '',
  email: '',
});

export const emptyPassenger = (): PassengerDraft => ({
  person: emptyPerson(),
  companion: 'MOTHER',
  companionName: '',
  authKind: 'NOTARIAL',
  authNumber: '',
  authIssuer: '',
  authDate: '',
  infant: null,
  pregnant: false,
  medicalCertificate: false,
  careAccepted: false,
});

/** Lo elegido en el plano: lugares por código y cupos por zona, en el orden en que se muestran los pasajeros. */
export type Picked = { codes: string[]; zones: Record<string, number> };

export type PickedPlace = { key: string; label: string; place: BookingPlace; price: string | null };

export function pickedPlaces(board: DeskBoard, picked: Picked): PickedPlace[] {
  const places = board.zones.flatMap((z) => z.places);
  const seats = picked.codes.flatMap((code) => {
    const p = places.find((x) => x.code === code);
    return p ? [{ key: code, label: placeLabel(p), place: { resourceCode: code }, price: p.price }] : [];
  });
  const pooled = board.zones.flatMap((z) =>
    Array.from({ length: picked.zones[z.code] ?? 0 }, (_, i) => ({
      key: `${z.code}#${i}`,
      label: `${z.name}, cupo ${i + 1}`,
      place: { zoneCode: z.code },
      price: z.pooled?.price ?? null,
    })),
  );
  return [...seats, ...pooled];
}

export function placeLabel(p: DeskPlace): string {
  if (p.asUnit) return `${p.code} completo`;
  if (p.kind === 'SEAT') return `asiento ${p.code}`;
  if (p.kind === 'BED') return `cama ${p.code}`;
  return p.code;
}

/** Alterna un lugar. Un camarote completo y sus camas no se eligen a la vez. */
export function togglePlace(board: DeskBoard, codes: string[], p: DeskPlace): string[] {
  if (codes.includes(p.code)) return codes.filter((c) => c !== p.code);
  const conflicting = new Set(
    board.zones
      .flatMap((z) => z.places)
      .filter((x) => (p.asUnit ? x.parentCode === p.code : x.asUnit && x.code === p.parentCode))
      .map((x) => x.code),
  );
  return [...codes.filter((c) => !conflicting.has(c)), p.code];
}

/** Edad a la fecha del viaje, o null si aún no se sabe. */
export function ageAt(p: PersonDraft, travelDate: string): number | null {
  if (p.birthDate) return ageOn(p.birthDate, travelDate);
  return /^\d{1,3}$/.test(p.age) ? Number(p.age) : null;
}

export const isMinor = (p: PersonDraft, travelDate: string): boolean => {
  const age = ageAt(p, travelDate);
  return age !== null && age < ADULT_AGE;
};
export const canCarryInfant = (p: PersonDraft, travelDate: string): boolean => {
  const age = ageAt(p, travelDate);
  return age !== null && age >= ADULT_AGE;
};

const orNull = (v: string) => (v.trim() === '' ? null : v.trim());

function person(p: PersonDraft): CustomerInput {
  return {
    givenNames: p.givenNames,
    lastNames: p.lastNames,
    docType: p.docType,
    docNumber: p.docNumber,
    nationality: p.nationality,
    sex: p.sex as Sex,
    birthDate: orNull(p.birthDate),
    phone: orNull(p.phone),
    emergencyPhone: orNull(p.emergencyPhone),
    email: orNull(p.email),
  };
}

const declaredAge = (p: PersonDraft) => (p.birthDate ? null : Number(p.age));

/** La petición de reserva. Se valida con `CreateBookingRequestSchema` antes de enviarla. */
export function bookingRequest(
  sale: { channelId: string; tripId: string; fromSeq: number; toSeq: number; travelDate: string },
  places: PickedPlace[],
  passengers: PassengerDraft[],
  consentTextVersion: string | null,
): CreateBookingRequest {
  return {
    channelId: sale.channelId,
    tripId: sale.tripId,
    fromSeq: sale.fromSeq,
    toSeq: sale.toSeq,
    passengers: places.map((place, i) => {
      const d = passengers[i] ?? emptyPassenger();
      const alone = d.companion === 'NONE';
      return {
        person: person(d.person),
        age: declaredAge(d.person),
        place: place.place,
        minor: isMinor(d.person, sale.travelDate)
          ? {
              companionRelationship: d.companion,
              companionName: alone ? null : d.companionName,
              authorization: needsTravelAuthorization(d.companion)
                ? { kind: d.authKind, number: d.authNumber, issuer: d.authIssuer, date: d.authDate }
                : null,
            }
          : null,
        infant:
          d.infant && canCarryInfant(d.person, sale.travelDate)
            ? {
                person: person(d.infant.person),
                age: declaredAge(d.infant.person),
                relationship: d.infant.relationship,
              }
            : null,
        pregnancy:
          d.pregnant && d.person.sex === 'FEMALE'
            ? {
                medicalCertificate: d.medicalCertificate,
                consentTextVersion: consentTextVersion ?? '',
                writtenAcceptance: d.careAccepted as true,
              }
            : null,
      };
    }),
  };
}

export const tooOldForInfant = (p: PersonDraft, travelDate: string): boolean => {
  const age = ageAt(p, travelDate);
  return age !== null && age >= INFANT_MAX_AGE;
};

// ---------------------------------------------------------------------------------------------------------------
// Pago
// ---------------------------------------------------------------------------------------------------------------

/** Medios del panel; Yape y Plin son una billetera con su marca. */
export const PAY_OPTIONS = [
  { value: 'CASH', label: 'Efectivo' },
  { value: 'YAPE', label: 'Yape' },
  { value: 'PLIN', label: 'Plin' },
  { value: 'CARD', label: 'Tarjeta' },
  { value: 'BANK_TRANSFER', label: 'Transferencia' },
] as const;
export type PayOption = (typeof PAY_OPTIONS)[number]['value'];
export type PaymentDraft = { option: PayOption; amount: string; reference: string };

/** Céntimos de un monto escrito («100», «100.5», «100,50»); null si no es un monto. */
export function cents(amount: string): number | null {
  const v = amount.trim().replace(',', '.');
  return /^\d{1,10}(\.\d{1,2})?$/.test(v) ? Math.round(Number(v) * 100) : null;
}
export const soles = (c: number): string => `S/ ${(c / 100).toFixed(2)}`;

export function paidCents(payments: PaymentDraft[]): number | null {
  let total = 0;
  for (const p of payments) {
    const c = cents(p.amount);
    if (c === null) return null;
    total += c;
  }
  return total;
}

export function paymentInput(p: PaymentDraft): {
  method: SalePaymentMethod;
  walletBrand: WalletBrand | null;
  amount: string;
  reference: string | null;
  provider: null;
} {
  const wallet = p.option === 'YAPE' || p.option === 'PLIN';
  return {
    method: wallet ? 'WALLET' : (p.option as SalePaymentMethod),
    walletBrand: wallet ? (p.option as WalletBrand) : null,
    amount: ((cents(p.amount) ?? 0) / 100).toFixed(2),
    reference: p.option === 'CASH' ? null : orNull(p.reference),
    provider: null,
  };
}

/** Código del boleto como se muestra (P29): `YB-H4T9K-X2MPA`. */
export const ticketLabel = (code: string): string => `YB-${code.slice(0, 5)}-${code.slice(5)}`;

/** Clave de idempotencia nueva (sin `randomUUID`, que exige contexto seguro). */
export function newIdempotencyKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** «12:40» de los segundos que quedan. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
