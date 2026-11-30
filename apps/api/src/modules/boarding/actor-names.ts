import type { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import type { UserDirectoryService } from '../identity/user-directory.service';

type Tx = Parameters<Parameters<TenantDbService['transaction']>[0]>[0];
type Actor = { kind: string; id: string };

/** Nombre de quien hizo cada registro (miembros de esta empresa; RLS), o null si ya no se sabe. */
export async function actorNames(
  tx: Tx,
  directory: UserDirectoryService,
  actors: Actor[],
): Promise<(actor: Actor) => string | null> {
  const ids = [...new Set(actors.filter((a) => a.kind === 'MEMBERSHIP').map((a) => a.id))];
  const members =
    ids.length === 0
      ? []
      : await tx.tenantMembership.findMany({
          where: { id: { in: ids } },
          select: { id: true, userId: true },
        });
  const users = await directory.describe(members.map((m) => m.userId));
  const userOf = new Map(members.map((m) => [m.id, m.userId]));
  return (a) =>
    a.kind === 'PLATFORM_USER' ? 'Soporte de YEBO' : (users.get(userOf.get(a.id) ?? '')?.fullName ?? null);
}
