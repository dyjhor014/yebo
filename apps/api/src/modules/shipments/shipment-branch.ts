import type { ShipmentBranch } from '@yebo/contracts';
import type { Prisma } from '../../generated/prisma/client';

export const BRANCH_SELECT = {
  id: true,
  code: true,
  name: true,
  location: { select: { name: true } },
} as const satisfies Prisma.BranchSelect;

export function toBranch(b: {
  id: string;
  code: string;
  name: string;
  location: { name: string };
}): ShipmentBranch {
  return { id: b.id, code: b.code, name: b.name, locationName: b.location.name };
}
