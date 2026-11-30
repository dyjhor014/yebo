import { Module } from '@nestjs/common';
import { BlindIndex } from '../../common/crypto/blind-index';
import { FieldEncryption } from '../../common/crypto/field-encryption';
import { PermissionsModule } from '../access/permissions.module';
import { IdentityModule } from '../identity/identity.module';
import { CustomersService } from './customers.service';
import { CustomersController } from './http/customers.controller';

/**
 * Clientes y datos personales (Fase 8.1, capa L2). Los usarán la venta (8.2), el embarque y el manifiesto (8.5) a
 * través de `CustomersService`; nadie más lee sus tablas.
 */
@Module({
  imports: [PermissionsModule, IdentityModule],
  controllers: [CustomersController],
  providers: [CustomersService, FieldEncryption, BlindIndex],
  exports: [CustomersService],
})
export class CustomersModule {}
