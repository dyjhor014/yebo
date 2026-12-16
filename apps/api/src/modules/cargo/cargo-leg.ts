/** Las paradas del viaje entre las que va una carga: sube donde se embarca y baja, después, donde se desembarca. */
export interface LegStop {
  seq: number;
  locationId: string;
  allowsBoarding: boolean;
  allowsAlighting: boolean;
}

export function cargoLeg<S extends LegStop>(
  stops: readonly S[],
  originLocationId: string,
  destinationLocationId: string,
): { from: S; to: S } | null {
  const last = stops.length - 1;
  const from = stops.find((s) => s.locationId === originLocationId && s.allowsBoarding && s.seq < last);
  const to = from
    ? stops.find((s) => s.seq > from.seq && s.locationId === destinationLocationId && s.allowsAlighting)
    : undefined;
  return from && to ? { from, to } : null;
}
