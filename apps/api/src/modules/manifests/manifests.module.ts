import { Module } from '@nestjs/common';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { PermissionsModule } from '../access/permissions.module';
import { CustomersModule } from '../customers/customers.module';
import { FleetContext } from '../fleet/fleet-context';
import { IdentityModule } from '../identity/identity.module';
import { TenancyModule } from '../tenancy/tenancy.module';
import { ManifestsController } from './http/manifests.controller';
import { ManifestsService } from './manifests.service';

/** Manifiestos versionados (Fase 8.5, capa L3): hoy, el de pasajeros. */
@Module({
  imports: [PermissionsModule, CustomersModule, IdentityModule, TenancyModule],
  controllers: [ManifestsController],
  providers: [ManifestsService, FleetContext, FieldEncryption],
})
export class ManifestsModule {}
