import { z } from 'zod';

/**
 * Fase 8.3 · Ventas y pagos registrados (data-dictionary §7; F8-Q1 y F8-Q10). Capa L2: una venta tiene líneas
 * genéricas con una referencia tipada a lo vendido y los pagos que la cubren. Sin caja todavía (Fase 11): un pago es
 * el registro de lo cobrado (medio, monto y referencia).
 */

export const SALE_PAYMENT_METHODS = ['CASH', 'CARD', 'BANK_TRANSFER', 'WALLET', 'GATEWAY'] as const;
export const SalePaymentMethodSchema = z.enum(SALE_PAYMENT_METHODS);
export type SalePaymentMethod = z.infer<typeof SalePaymentMethodSchema>;
export const SALE_PAYMENT_METHOD_NAME: Record<SalePaymentMethod, string> = {
  CASH: 'Efectivo',
  CARD: 'Tarjeta',
  BANK_TRANSFER: 'Transferencia',
  WALLET: 'Billetera',
  GATEWAY: 'Pasarela de pago',
};

export const WalletBrandSchema = z.enum(['YAPE', 'PLIN']);
export type WalletBrand = z.infer<typeof WalletBrandSchema>;

export const SaleStatusSchema = z.enum(['OPEN', 'CONFIRMED', 'CANCELLED']);
export type SaleStatus = z.infer<typeof SaleStatusSchema>;

/** Monto positivo en soles, con hasta 2 decimales; se normaliza a `0.00`. */
export const PositiveMoneySchema = z
  .string()
  .trim()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, 'Monto en soles con hasta 2 decimales')
  .transform((v) => Number(v).toFixed(2))
  .refine((v) => Number(v) > 0, 'El monto debe ser mayor que cero');

/** Una venta se cubre con 1 a 5 pagos (p. ej., parte en efectivo y parte con Yape). */
export const SALE_MAX_PAYMENTS = 5;

/**
 * Un pago registrado. La referencia (n.º de operación o de voucher) es obligatoria salvo en efectivo; la billetera
 * lleva su marca; la pasarela, su proveedor. El canal limita los medios: en línea no hay efectivo, y la pasarela es
 * solo en línea.
 */
export const PaymentInputSchema = z
  .object({
    method: SalePaymentMethodSchema,
    walletBrand: WalletBrandSchema.nullable(),
    amount: PositiveMoneySchema,
    reference: z.string().trim().min(1).max(100).nullable(),
    provider: z
      .string()
      .trim()
      .regex(/^[a-z0-9_-]{2,40}$/, 'Proveedor: de 2 a 40 minúsculas, dígitos, guiones o guiones bajos')
      .nullable(),
  })
  .strict()
  .superRefine((p, ctx) => {
    if ((p.method === 'WALLET') !== (p.walletBrand !== null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['walletBrand'],
        message:
          p.method === 'WALLET' ? 'Indica la billetera (Yape o Plin)' : 'Solo una billetera lleva marca',
      });
    }
    if (p.method !== 'CASH' && p.reference === null) {
      ctx.addIssue({
        code: 'custom',
        path: ['reference'],
        message: 'Indica la referencia del pago (n.º de operación o de voucher)',
      });
    }
    if ((p.method === 'GATEWAY') !== (p.provider !== null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['provider'],
        message:
          p.method === 'GATEWAY' ? 'Indica el proveedor de la pasarela' : 'Solo la pasarela lleva proveedor',
      });
    }
  });
export type PaymentInput = z.infer<typeof PaymentInputSchema>;
export type PaymentInputRaw = z.input<typeof PaymentInputSchema>;

export const PaymentViewSchema = z.object({
  id: z.string(),
  method: SalePaymentMethodSchema,
  walletBrand: WalletBrandSchema.nullable(),
  amount: z.string(),
  reference: z.string().nullable(),
  provider: z.string().nullable(),
  receivedAt: z.string(),
});
export type PaymentView = z.infer<typeof PaymentViewSchema>;

export const SaleViewSchema = z.object({
  id: z.string(),
  code: z.string(),
  status: SaleStatusSchema,
  currency: z.literal('PEN'),
  subtotal: z.string(),
  discountTotal: z.string(),
  total: z.string(),
  paidTotal: z.string(),
  /** Fase 8.4: importe de las líneas anuladas (sin contar las que pasaron a otra por un cambio); sin reembolso aún. */
  cancelledTotal: z.string(),
  payments: z.array(PaymentViewSchema),
  createdAt: z.string(),
});
export type SaleView = z.infer<typeof SaleViewSchema>;
