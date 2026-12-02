import { Injectable } from '@nestjs/common';
import { maskTail, type PartyDocType } from '@yebo/contracts';
import { BlindIndex } from '../../common/crypto/blind-index';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { FleetContext } from '../fleet/fleet-context';

/**
 * Documentos de las personas de un envío: cifrados (AAD = tabla.columna:id) y con índice ciego. El tipo de documento entra
 * en el índice: el mismo número con otro tipo no coincide.
 */
@Injectable()
export class ShipmentPeople {
  constructor(
    private readonly ctx: FleetContext,
    private readonly crypto: FieldEncryption,
    private readonly bidx: BlindIndex,
  ) {}

  index(docType: PartyDocType, docNumber: string): Uint8Array<ArrayBuffer> {
    return new Uint8Array(
      this.bidx.of(this.ctx.tenantId(), `shipment_party.doc_number.${docType}`, docNumber),
    );
  }

  matches(
    stored: { docType: PartyDocType; docNumberBidx: Uint8Array },
    given: { docType: PartyDocType; docNumber: string },
  ): boolean {
    return (
      stored.docType === given.docType &&
      Buffer.from(stored.docNumberBidx).equals(Buffer.from(this.index(given.docType, given.docNumber)))
    );
  }

  encrypt(table: string, column: string, id: string, value: string) {
    const { ciphertext, keyVersion } = this.crypto.encrypt(
      Buffer.from(value, 'utf8'),
      `${table}.${column}:${id}`,
    );
    return { ciphertext: new Uint8Array(ciphertext), keyVersion };
  }

  decrypt(table: string, column: string, id: string, ciphertext: Uint8Array, keyVersion: number): string {
    return this.crypto
      .decrypt({ ciphertext: Buffer.from(ciphertext), keyVersion }, `${table}.${column}:${id}`)
      .toString('utf8');
  }

  /** Columnas de una persona con su documento. */
  columns(
    table: string,
    id: string,
    p: { docType: PartyDocType; docNumber: string; givenNames: string; lastNames: string },
  ) {
    const doc = this.encrypt(table, 'doc_number', id, p.docNumber);
    return {
      docType: p.docType,
      docNumberCiphertext: doc.ciphertext,
      docNumberBidx: this.index(p.docType, p.docNumber),
      keyVersion: doc.keyVersion,
      givenNames: p.givenNames,
      lastNames: p.lastNames,
    };
  }

  maskedDoc(table: string, row: { id: string; docNumberCiphertext: Uint8Array; keyVersion: number }): string {
    return maskTail(this.decrypt(table, 'doc_number', row.id, row.docNumberCiphertext, row.keyVersion));
  }
}
