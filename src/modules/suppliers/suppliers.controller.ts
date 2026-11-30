import {
  Controller,
  Get,
  Post,
  Body,
  Put,
  Patch,
  Delete,
  Param,
  ParseUUIDPipe,
  UseGuards,
  Query,
  Header,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConsumes } from '@nestjs/swagger';
import { ApiListQueries } from 'src/utils/decorators';
import { type QueryParams, type User } from 'src/utils/types';
import { PermissionGuard } from 'src/modules/auth/guards/permission.guard';
import { AllowedPermission } from 'src/modules/auth/decorators/allowed-permission.decorator';
import { RequestUser } from 'src/modules/auth/decorators/request-user.decorator';
import { PERMISSIONS } from 'src/utils/constants';
import { DocumentUploadInterceptor } from 'src/utils/interceptors/document-upload.interceptor';
import { SuppliersService } from './suppliers.service';
import { CreateSupplierDto } from './dto/create-supplier.dto';
import { CreateAddressDto } from 'src/utils/dto/create-address.dto';
import { CreateContactPersonDto } from 'src/utils/dto/create-contact-person.dto';
import { UpdateSupplierDto } from './dto/update-supplier.dto';
import { CreateAdvancePaymentCertificateDto } from './dto/create-advance-payment-certificate.dto';
import { UpdateAdvancePaymentCertificateDto } from './dto/update-advance-payment-certificate.dto';

@Controller('suppliers')
export class SuppliersController {
  constructor(private readonly suppliersService: SuppliersService) {}

  @Post()
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.ADD_SUPPLIER)
  @ApiBearerAuth()
  create(@Body() createSupplierDto: CreateSupplierDto, @RequestUser() user: User) {
    return this.suppliersService.create(createSupplierDto, user);
  }

  @Get()
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_SUPPLIERS)
  @ApiBearerAuth()
  @ApiListQueries()
  list(@Query() query: QueryParams) {
    return this.suppliersService.list(query);
  }

  @Get(':id')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_SUPPLIERS)
  @ApiBearerAuth()
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.suppliersService.get(id);
  }

  @Put(':id')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_SUPPLIER)
  @ApiBearerAuth()
  update(@Param('id', ParseUUIDPipe) id: string, @Body() updateSupplierDto: UpdateSupplierDto) {
    return this.suppliersService.update(id, updateSupplierDto);
  }

  @Put(':id/blacklist')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_SUPPLIER)
  @ApiBearerAuth()
  addToBlacklist(@Param('id', ParseUUIDPipe) id: string, @RequestUser() user: User) {
    return this.suppliersService.addToBlacklist(id, user);
  }

  @Delete(':id/blacklist')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_SUPPLIER)
  @ApiBearerAuth()
  removeFromBlacklist(@Param('id', ParseUUIDPipe) id: string) {
    return this.suppliersService.removeFromBlacklist(id);
  }

  // ========================= Addresses =========================

  @Post(':id/addresses')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_SUPPLIER)
  @ApiBearerAuth()
  addAddress(@Param('id', ParseUUIDPipe) id: string, @Body() createSupplierAddressDto: CreateAddressDto) {
    return this.suppliersService.addAddress(id, createSupplierAddressDto);
  }

  @Get(':id/addresses')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_SUPPLIERS)
  @ApiBearerAuth()
  listAddresses(@Param('id', ParseUUIDPipe) id: string) {
    return this.suppliersService.listAddresses(id);
  }

  @Put(':id/addresses/:addressId/default')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_SUPPLIER)
  @ApiBearerAuth()
  setDefaultAddress(@Param('id', ParseUUIDPipe) id: string, @Param('addressId', ParseUUIDPipe) addressId: string) {
    return this.suppliersService.setDefaultAddress(id, addressId);
  }

  // ========================= Contact persons =========================

  @Post(':id/contact-persons')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_SUPPLIER)
  @ApiBearerAuth()
  addContactPerson(@Param('id', ParseUUIDPipe) id: string, @Body() createContactPersonDto: CreateContactPersonDto) {
    return this.suppliersService.addContactPerson(id, createContactPersonDto);
  }

  @Get(':id/contact-persons')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_SUPPLIERS)
  @ApiBearerAuth()
  listContactPersons(@Param('id', ParseUUIDPipe) id: string) {
    return this.suppliersService.listContactPersons(id);
  }

  @Put(':id/contact-persons/:contactPersonId/primary')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_SUPPLIER)
  @ApiBearerAuth()
  setPrimaryContactPerson(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('contactPersonId', ParseUUIDPipe) contactPersonId: string,
  ) {
    return this.suppliersService.setPrimaryContactPerson(id, contactPersonId);
  }

  // ========================= Advance payment certificates =========================

  @Get(':id/advance-payment-certificates')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_SUPPLIER_ADVANCE_PAYMENT_CERTIFICATES)
  @ApiBearerAuth()
  listAdvancePaymentCertificates(@Param('id', ParseUUIDPipe) id: string) {
    return this.suppliersService.listAdvancePaymentCertificates(id);
  }

  @Post(':id/advance-payment-certificates')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.ADD_SUPPLIER_ADVANCE_PAYMENT_CERTIFICATE)
  @ApiBearerAuth()
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
        validFrom: { type: 'string', format: 'date' },
        validTo: { type: 'string', format: 'date' },
        requestNumber: { type: 'string' },
        officeReferenceNumber: { type: 'string' },
        issuedNumber: { type: 'string' },
        noticeDate: { type: 'string', format: 'date' },
        notes: { type: 'string' },
      },
      required: ['validFrom', 'validTo'],
    },
  })
  @UseInterceptors(DocumentUploadInterceptor('file'))
  addAdvancePaymentCertificate(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateAdvancePaymentCertificateDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @RequestUser() user: User,
  ) {
    return this.suppliersService.addAdvancePaymentCertificate(id, dto, file, user);
  }

  @Patch(':id/advance-payment-certificates/:certificateId')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.UPDATE_SUPPLIER_ADVANCE_PAYMENT_CERTIFICATE)
  @ApiBearerAuth()
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
        validFrom: { type: 'string', format: 'date' },
        validTo: { type: 'string', format: 'date' },
        requestNumber: { type: 'string' },
        officeReferenceNumber: { type: 'string' },
        issuedNumber: { type: 'string' },
        noticeDate: { type: 'string', format: 'date' },
        notes: { type: 'string' },
        removeFile: { type: 'boolean' },
      },
    },
  })
  @UseInterceptors(DocumentUploadInterceptor('file'))
  updateAdvancePaymentCertificate(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('certificateId', ParseUUIDPipe) certificateId: string,
    @Body() dto: UpdateAdvancePaymentCertificateDto,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    return this.suppliersService.updateAdvancePaymentCertificate(id, certificateId, dto, file);
  }

  @Get(':id/advance-payment-certificates/:certificateId/file')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.READ_SUPPLIER_ADVANCE_PAYMENT_CERTIFICATES)
  @ApiBearerAuth()
  @Header('Cache-Control', 'no-store')
  getAdvancePaymentCertificateFile(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('certificateId', ParseUUIDPipe) certificateId: string,
  ) {
    return this.suppliersService.getAdvancePaymentCertificateFile(id, certificateId);
  }

  @Delete(':id/advance-payment-certificates/:certificateId')
  @UseGuards(PermissionGuard)
  @AllowedPermission(PERMISSIONS.DELETE_SUPPLIER_ADVANCE_PAYMENT_CERTIFICATE)
  @ApiBearerAuth()
  deleteAdvancePaymentCertificate(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('certificateId', ParseUUIDPipe) certificateId: string,
  ) {
    return this.suppliersService.deleteAdvancePaymentCertificate(id, certificateId);
  }
}
