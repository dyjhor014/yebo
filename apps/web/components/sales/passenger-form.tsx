'use client';

import {
  DOC_TYPES,
  DOC_TYPE_NAME,
  docNumberError,
  needsTravelAuthorization,
  normalizeDocNumber,
  type BookingSettings,
  type CompanionRelationship,
  type DeskCareConsent,
  type InfantRelationship,
} from '@yebo/contracts';
import { Alert, Input, Select, Success, Warning } from '@yebo/ui/form';
import { useState } from 'react';
import { Check } from '@/components/panel/kit';
import { deskApi } from '@/lib/panel-api';
import {
  ageAt,
  canCarryInfant,
  emptyPerson,
  isMinor,
  tooOldForInfant,
  type PassengerDraft,
  type PersonDraft,
} from '@/lib/sale-draft';

const COMPANION: Record<CompanionRelationship, string> = {
  FATHER: 'Su padre',
  MOTHER: 'Su madre',
  GUARDIAN: 'Su tutor',
  RELATIVE: 'Otro familiar',
  OTHER: 'Otra persona',
  NONE: 'Viaja solo',
};
const INFANT_OF: Record<InfantRelationship, string> = {
  MOTHER: 'Su madre',
  FATHER: 'Su padre',
  GUARDIAN: 'Su tutor',
  RELATIVE: 'Otro familiar',
  OTHER: 'Otra persona',
};
/** Nacionalidades frecuentes primero; cualquier otra, por su código de país. */
const NATIONALITIES = [
  'PE',
  'BR',
  'CO',
  'EC',
  'BO',
  'CL',
  'VE',
  'AR',
  'US',
  'ES',
  'FR',
  'DE',
  'GB',
  'IT',
  'CN',
  'JP',
];
const COUNTRY = new Intl.DisplayNames(['es-PE'], { type: 'region' });

/** Datos de una persona. Al completar un documento ya registrado se proponen los suyos. */
function PersonFields({
  person,
  onChange,
  travelDate,
  required,
  infant = false,
}: {
  person: PersonDraft;
  onChange: (p: PersonDraft) => void;
  travelDate: string;
  required: BookingSettings['requiredPassengerFields'];
  infant?: boolean;
}) {
  const [found, setFound] = useState(false);
  const set = (patch: Partial<PersonDraft>) => onChange({ ...person, ...patch });
  const normalized = normalizeDocNumber(person.docNumber);
  const docError = person.docNumber && normalized ? docNumberError(person.docType, normalized) : null;

  const lookup = async () => {
    setFound(false);
    if (!normalized || docError) return;
    try {
      const { customer } = await deskApi.customer(person.docType, normalized);
      if (!customer) return;
      onChange({
        ...person,
        givenNames: customer.givenNames,
        lastNames: customer.lastNames,
        nationality: customer.nationality,
        sex: customer.sex,
        birthDate: customer.birthDate ?? person.birthDate,
      });
      setFound(true);
    } catch {
      // La propuesta es una ayuda: si falla, se escriben los datos a mano.
    }
  };
  const age = ageAt(person, travelDate);
  const nationalities = NATIONALITIES.includes(person.nationality)
    ? NATIONALITIES
    : [person.nationality, ...NATIONALITIES];
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <Select
          label="Documento"
          value={person.docType}
          onChange={(e) => set({ docType: e.target.value as PersonDraft['docType'] })}
        >
          {DOC_TYPES.map((t) => (
            <option key={t} value={t}>
              {DOC_TYPE_NAME[t]}
            </option>
          ))}
        </Select>
        <Input
          label="Número"
          value={person.docNumber}
          onChange={(e) => {
            setFound(false);
            set({ docNumber: e.target.value });
          }}
          onBlur={() => void lookup()}
          required
          maxLength={40}
          autoComplete="off"
          inputMode={person.docType === 'DNI' ? 'numeric' : 'text'}
        />
        <Input
          label="Nombres"
          value={person.givenNames}
          onChange={(e) => set({ givenNames: e.target.value })}
          required
          maxLength={80}
          autoComplete="off"
        />
        <Input
          label="Apellidos"
          value={person.lastNames}
          onChange={(e) => set({ lastNames: e.target.value })}
          required
          maxLength={80}
          autoComplete="off"
        />
        <Select
          label="Nacionalidad"
          value={person.nationality}
          onChange={(e) => set({ nationality: e.target.value })}
        >
          {nationalities.map((c) => (
            <option key={c} value={c}>
              {COUNTRY.of(c) ?? c}
            </option>
          ))}
        </Select>
        <Select
          label="Sexo"
          value={person.sex}
          onChange={(e) => set({ sex: e.target.value as PersonDraft['sex'] })}
          required
        >
          <option value="">Elige</option>
          <option value="FEMALE">Femenino</option>
          <option value="MALE">Masculino</option>
        </Select>
        <Input
          label={required.includes('birthDate') ? 'Fecha de nacimiento' : 'Fecha de nacimiento (opcional)'}
          type="date"
          value={person.birthDate}
          max={travelDate}
          onChange={(e) => set({ birthDate: e.target.value })}
          required={required.includes('birthDate')}
        />
        {person.birthDate ? (
          <Input label="Edad al viajar" value={age ?? ''} readOnly />
        ) : (
          <Input
            label="Edad al viajar"
            type="number"
            min={0}
            max={infant ? 4 : 120}
            value={person.age}
            onChange={(e) => set({ age: e.target.value })}
            required
          />
        )}
        {!infant && required.includes('phone') && (
          <Input
            label="Teléfono"
            type="tel"
            value={person.phone}
            onChange={(e) => set({ phone: e.target.value })}
            required
          />
        )}
        {!infant && required.includes('emergencyPhone') && (
          <Input
            label="Teléfono de emergencia"
            type="tel"
            value={person.emergencyPhone}
            onChange={(e) => set({ emergencyPhone: e.target.value })}
            required
          />
        )}
        {!infant && required.includes('email') && (
          <Input
            label="Correo"
            type="email"
            value={person.email}
            onChange={(e) => set({ email: e.target.value })}
            required
          />
        )}
      </div>
      {docError && <Alert>{docError}</Alert>}
      {found && (
        <Success>Ya es cliente: se completaron sus datos. Revísalos con el documento a la vista.</Success>
      )}
    </div>
  );
}

export function PassengerForm({
  index,
  label,
  draft,
  onChange,
  travelDate,
  settings,
  consent,
}: {
  index: number;
  label: string;
  draft: PassengerDraft;
  onChange: (d: PassengerDraft) => void;
  travelDate: string;
  settings: BookingSettings;
  consent: DeskCareConsent | null;
}) {
  const set = (patch: Partial<PassengerDraft>) => onChange({ ...draft, ...patch });
  const minor = isMinor(draft.person, travelDate);
  return (
    <fieldset className="flex min-w-0 flex-col gap-3 border-t border-divider pt-3 pb-2 first:border-t-0 first:pt-0">
      <legend className="pr-3 font-bold">
        Pasajero {index + 1} · {label}
      </legend>
      <PersonFields
        person={draft.person}
        onChange={(person) => set({ person })}
        travelDate={travelDate}
        required={settings.requiredPassengerFields}
      />

      {minor && (
        <div
          role="group"
          aria-label={`Menor de edad, pasajero ${index + 1}`}
          className="flex flex-col gap-3 rounded-[var(--radius-control)] bg-canvas p-3"
        >
          <Warning>
            Es menor de edad: indica con quién viaja. Sin su padre ni su madre, hace falta la autorización.
          </Warning>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <Select
              label="Viaja con"
              value={draft.companion}
              onChange={(e) => set({ companion: e.target.value as CompanionRelationship })}
            >
              {Object.entries(COMPANION).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </Select>
            {draft.companion !== 'NONE' && (
              <Input
                label="Nombre de quien lo acompaña"
                value={draft.companionName}
                onChange={(e) => set({ companionName: e.target.value })}
                required
                maxLength={160}
              />
            )}
            {needsTravelAuthorization(draft.companion) && (
              <>
                <Select
                  label="Autorización"
                  value={draft.authKind}
                  onChange={(e) => set({ authKind: e.target.value as PassengerDraft['authKind'] })}
                >
                  <option value="NOTARIAL">Notarial</option>
                  <option value="JUDICIAL">Judicial</option>
                </Select>
                <Input
                  label="Número de la autorización"
                  value={draft.authNumber}
                  onChange={(e) => set({ authNumber: e.target.value })}
                  required
                  maxLength={60}
                />
                <Input
                  label="Notaría o juzgado"
                  value={draft.authIssuer}
                  onChange={(e) => set({ authIssuer: e.target.value })}
                  required
                  maxLength={120}
                />
                <Input
                  label="Fecha de la autorización"
                  type="date"
                  value={draft.authDate}
                  onChange={(e) => set({ authDate: e.target.value })}
                  required
                />
              </>
            )}
          </div>
        </div>
      )}

      {canCarryInfant(draft.person, travelDate) && (
        <>
          <Check
            label="Lleva un infante en brazos (menor de 5 años, sin asiento)"
            checked={draft.infant !== null}
            onChange={(v) => set({ infant: v ? { person: emptyPerson(), relationship: 'MOTHER' } : null })}
          />
          {draft.infant && (
            <div
              role="group"
              aria-label={`Infante del pasajero ${index + 1}`}
              className="flex flex-col gap-3 rounded-[var(--radius-control)] bg-canvas p-3"
            >
              <PersonFields
                person={draft.infant.person}
                onChange={(person) =>
                  set({ infant: { person, relationship: draft.infant?.relationship ?? 'MOTHER' } })
                }
                travelDate={travelDate}
                required={settings.requiredPassengerFields.filter((f) => f === 'birthDate')}
                infant
              />
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                <Select
                  label="El pasajero es"
                  value={draft.infant.relationship}
                  onChange={(e) =>
                    draft.infant &&
                    set({ infant: { ...draft.infant, relationship: e.target.value as InfantRelationship } })
                  }
                >
                  {Object.entries(INFANT_OF).map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </Select>
              </div>
              {tooOldForInfant(draft.infant.person, travelDate) && (
                <Alert>Desde los 5 años viaja en su propio lugar.</Alert>
              )}
            </div>
          )}
        </>
      )}

      {draft.person.sex === 'FEMALE' && consent?.consentTextVersion && (
        <>
          <Check
            label="Declara que está gestante (opcional; dato de salud)"
            checked={draft.pregnant}
            onChange={(pregnant) => set({ pregnant, careAccepted: false })}
          />
          {draft.pregnant && (
            <div
              role="group"
              aria-label={`Consentimiento del pasajero ${index + 1}`}
              className="flex flex-col gap-2 rounded-[var(--radius-control)] bg-canvas p-3 text-sm leading-5"
            >
              <p>{consent.consentText}</p>
              <Check
                label="Aceptó este texto por escrito"
                checked={draft.careAccepted}
                onChange={(careAccepted) => set({ careAccepted })}
              />
              <Check
                label="Presentó certificado médico"
                checked={draft.medicalCertificate}
                onChange={(medicalCertificate) => set({ medicalCertificate })}
              />
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}
