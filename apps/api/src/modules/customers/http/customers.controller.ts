import { Body, Controller, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  CustomerInputSchema,
  CustomerSearchSchema,
  GrantConsentRequestSchema,
  RevealRequestSchema,
  type AccessLogResponse,
  type Consent,
  type ConsentsResponse,
  type Customer,
  type CustomersResponse,
  type DataPurposesResponse,
  type RevealResponse,
} from '@yebo/contracts';
import { createZodDto } from 'nestjs-zod';
import { AppError } from '../../../common/errors/app-error';
import { Protected } from '../../access/route-policy';
import { CustomersService } from '../customers.service';

class CustomerInputDto extends createZodDto(CustomerInputSchema) {}
class RevealRequestDto extends createZodDto(RevealRequestSchema) {}
class GrantConsentRequestDto extends createZodDto(GrantConsentRequestSchema) {}

/**
 * Clientes y datos personales (Fase 8.1; Ley N.º 29733). `customers.manage` busca, registra y corrige (los datos
 * protegidos, enmascarados); `customers.pii.read` (sensible) revela el dato completo y ve el registro de accesos.
 * Categorías: buscar y ver, READ; registrar y consentir, NEW_COMMERCIAL (con la venta); corregir, AFTER_SALES;
 * revocar un consentimiento, CONFIGURE_COMPLIANCE (es un derecho: se puede también con la empresa suspendida).
 */
@ApiTags('customers')
@Controller({ version: '1' })
export class CustomersController {
  constructor(private readonly service: CustomersService) {}

  /** `?docType=DNI&docNumber=12345678` (exacta, por índice ciego) o `?q=Pérez` (nombres o apellidos que empiezan). */
  @Get('customers')
  @Protected('customers.manage', 'READ')
  async search(@Query() query: Record<string, unknown>): Promise<CustomersResponse> {
    const parsed = CustomerSearchSchema.safeParse(query);
    if (!parsed.success) {
      throw new AppError('VALIDATION_FAILED', parsed.error.issues[0]?.message ?? 'Búsqueda no válida', 400);
    }
    return { customers: await this.service.search(parsed.data) };
  }

  @Post('customers')
  @Protected('customers.manage', 'NEW_COMMERCIAL')
  create(@Body() body: CustomerInputDto): Promise<Customer> {
    return this.service.create(body);
  }

  @Get('customers/:id')
  @Protected('customers.manage', 'READ')
  get(@Param('id') id: string): Promise<Customer> {
    return this.service.get(id);
  }

  @Put('customers/:id')
  @Protected('customers.manage', 'AFTER_SALES')
  update(@Param('id') id: string, @Body() body: CustomerInputDto): Promise<Customer> {
    return this.service.update(id, body);
  }

  /** Datos completos; cada campo revelado queda en el registro de accesos. */
  @Post('customers/:id/reveal')
  @HttpCode(200)
  @Protected('customers.pii.read', 'READ')
  reveal(@Param('id') id: string, @Body() body: RevealRequestDto): Promise<RevealResponse> {
    return this.service.reveal(id, body);
  }

  @Get('customers/:id/access-log')
  @Protected('customers.pii.read', 'READ')
  accessLog(@Param('id') id: string): Promise<AccessLogResponse> {
    return this.service.accessLog(id);
  }

  @Get('customers/:id/consents')
  @Protected('customers.manage', 'READ')
  async consents(@Param('id') id: string): Promise<ConsentsResponse> {
    return { consents: await this.service.consents(id) };
  }

  @Post('customers/:id/consents')
  @Protected('customers.manage', 'NEW_COMMERCIAL')
  grant(@Param('id') id: string, @Body() body: GrantConsentRequestDto): Promise<Consent> {
    return this.service.grantConsent(id, body);
  }

  @Post('customers/:id/consents/:consentId/revoke')
  @HttpCode(200)
  @Protected('customers.manage', 'CONFIGURE_COMPLIANCE')
  revoke(@Param('id') id: string, @Param('consentId') consentId: string): Promise<Consent> {
    return this.service.revokeConsent(id, consentId);
  }

  @Get('data-processing-purposes')
  @Protected('customers.manage', 'READ')
  async purposes(): Promise<DataPurposesResponse> {
    return { purposes: await this.service.purposes() };
  }
}
