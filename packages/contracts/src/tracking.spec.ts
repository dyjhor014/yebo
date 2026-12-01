import {
  PUBLIC_TRACKING_STATUSES,
  SHIPMENT_STATUSES,
  TrackRequestSchema,
  publicTrackingStatus,
} from './index';

describe('Fase 9.5 · seguimiento', () => {
  it('cada estado tiene su forma pública; la recepción solo es la primera vez', () => {
    for (const s of SHIPMENT_STATUSES)
      expect(PUBLIC_TRACKING_STATUSES).toContain(publicTrackingStatus(s, false));
    expect(
      (['RECEIVED', 'ARRIVED', 'INCIDENT', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const).map((s) =>
        publicTrackingStatus(s, false),
      ),
    ).toEqual(['IN_WAREHOUSE', 'IN_WAREHOUSE', 'IN_REVIEW', 'IN_TRANSIT', 'DELIVERED']);
    expect(publicTrackingStatus('RECEIVED', true)).toBe('RECEIVED');
  });

  it('el pedido lleva solo el código', () => {
    expect(TrackRequestSchema.safeParse({ code: 'YE-1' }).success).toBe(true);
    for (const bad of [
      {},
      { code: '' },
      { code: 1 },
      { code: 'x'.repeat(41) },
      { code: 'x', docNumber: '1' },
    ])
      expect(TrackRequestSchema.safeParse(bad).success).toBe(false);
  });
});
