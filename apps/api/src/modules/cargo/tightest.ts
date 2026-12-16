/** El tramo más lleno de un cupo entre dos paradas: lo ocupado ahí, y de dónde a dónde. */
export function tightest(
  segments: readonly { seq: number; from: string; to: string }[],
  used: readonly number[],
  from: number,
  to: number,
) {
  let at = from;
  for (let i = from; i < to; i++) if ((used[i] ?? 0) > (used[at] ?? 0)) at = i;
  return { used: used[at] ?? 0, segment: { from: segments[at]?.from ?? '', to: segments[at]?.to ?? '' } };
}
