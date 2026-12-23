import { z } from 'zod';

/**
 * Fase 10 · Tipos de renglón de la carga (F10-Q1), compartidos por el pedido (cargo.ts) y la asignación
 * (cargo-assignments.ts).
 */
export const VEHICLE_KINDS = ['MOTORCYCLE', 'CAR', 'PICKUP', 'TRUCK', 'TRACTOR'] as const;
export const GOODS_KINDS = ['GENERAL', 'OVERSIZED', 'HEAVY_MACHINERY'] as const;
export const CARGO_ITEM_KINDS = [...GOODS_KINDS, ...VEHICLE_KINDS] as const;
export const CargoItemKindSchema = z.enum(CARGO_ITEM_KINDS);
export type CargoItemKind = z.infer<typeof CargoItemKindSchema>;
export const isVehicleKind = (k: CargoItemKind): boolean => (VEHICLE_KINDS as readonly string[]).includes(k);
/** El módulo que exige cada tipo (F10-Q1). */
export const moduleOfKind = (k: CargoItemKind): 'CARGO' | 'VEHICLE_TRANSPORT' =>
  isVehicleKind(k) ? 'VEHICLE_TRANSPORT' : 'CARGO';
/** Tipos que siempre llevan medidas: se comparan con la cubierta al asignar (10.2). */
export const KINDS_WITH_DIMENSIONS: readonly CargoItemKind[] = [
  'OVERSIZED',
  'HEAVY_MACHINERY',
  ...VEHICLE_KINDS,
];
export const CARGO_ITEM_KIND_NAME: Record<CargoItemKind, string> = {
  GENERAL: 'Carga general',
  OVERSIZED: 'Carga sobredimensionada',
  HEAVY_MACHINERY: 'Maquinaria pesada',
  MOTORCYCLE: 'Moto',
  CAR: 'Auto',
  PICKUP: 'Camioneta',
  TRUCK: 'Camión',
  TRACTOR: 'Tractor',
};

/** Renglones de un pedido (y de una asignación por llamada). */
export const CARGO_MAX_ITEMS = 50;
