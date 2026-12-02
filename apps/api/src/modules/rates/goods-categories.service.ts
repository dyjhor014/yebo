import { Injectable } from '@nestjs/common';
import type { CreateGoodsCategoryRequest, GoodsCategory, UpdateGoodsCategoryRequest } from '@yebo/contracts';
import { z } from 'zod';
import { AppError } from '../../common/errors/app-error';
import { Prisma } from '../../generated/prisma/client';
import { TenantDbService } from '../../infrastructure/database/tenant-db.service';
import { FleetContext } from '../fleet/fleet-context';

const UUID = z.uuid();
const NOT_FOUND = () => new AppError('NOT_FOUND', 'Recurso no encontrado', 404);

/** Categorías de mercancía de la empresa (F9-Q15): qué recibe y qué no lo decide ella. */
@Injectable()
export class GoodsCategoriesService {
  constructor(
    private readonly db: TenantDbService,
    private readonly ctx: FleetContext,
  ) {}

  async list(): Promise<GoodsCategory[]> {
    const rows = await this.db.transaction((tx) =>
      tx.goodsCategory.findMany({ orderBy: [{ name: 'asc' }, { code: 'asc' }] }),
    );
    return rows.map(toCategory);
  }

  async create(input: CreateGoodsCategoryRequest): Promise<GoodsCategory> {
    try {
      return toCategory(
        await this.db.transaction((tx) =>
          tx.goodsCategory.create({ data: { tenantId: this.ctx.tenantId(), ...input } }),
        ),
      );
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        throw new AppError('CONFLICT', `Ya hay una categoría con el código ${input.code}`, 409);
      }
      throw e;
    }
  }

  async update(id: string, input: UpdateGoodsCategoryRequest): Promise<GoodsCategory> {
    return this.change(id, input);
  }

  async archive(id: string, archived: boolean): Promise<GoodsCategory> {
    return this.change(id, { archivedAt: archived ? this.ctx.now() : null });
  }

  private async change(
    id: string,
    data: Prisma.GoodsCategoryUpdateManyMutationInput,
  ): Promise<GoodsCategory> {
    if (!UUID.safeParse(id).success) throw NOT_FOUND();
    return this.db.transaction(async (tx) => {
      const { count } = await tx.goodsCategory.updateMany({ where: { id }, data });
      const row = count === 1 ? await tx.goodsCategory.findFirst({ where: { id } }) : null;
      if (!row) throw NOT_FOUND();
      return toCategory(row);
    });
  }
}

function toCategory(r: {
  id: string;
  code: string;
  name: string;
  accepted: boolean;
  archivedAt: Date | null;
}): GoodsCategory {
  return { id: r.id, code: r.code, name: r.name, accepted: r.accepted, archived: r.archivedAt !== null };
}
