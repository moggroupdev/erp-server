import { createReadStream, existsSync } from 'fs';
import { and, desc, eq, exists, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  StreamableFile,
} from '@nestjs/common';
import { DRIZZLE, type DrizzleDB } from 'src/database/database.constants';
import {
  materialCategorySubs,
  materialPurchaseOrderItems,
  materialPurchaseOrders,
  materials,
  supplierAddresses,
  supplierAdvancePaymentCertificates,
  supplierContactPersons,
  suppliers,
} from 'src/database/schema';
import { QueryParams, User } from 'src/utils/types';
import { translate } from 'src/utils/i18n/translate';
import { QueryBuilderService } from 'src/utils/services/query-builder.service';
import { UploaderService } from 'src/utils/services/uploader.service';
import {
  buildCertificateContentDisposition,
  decodeMulterOriginalName,
  resolveCertificateContentType,
  SUPPLIER_ADVANCE_PAYMENT_CERTIFICATE_SUBDIRECTORY,
} from 'src/utils/helpers/supplier-advance-payment-certificate-file';
import { CreateSupplierDto } from './dto/create-supplier.dto';
import { CreateAddressDto } from 'src/utils/dto/create-address.dto';
import { CreateContactPersonDto } from 'src/utils/dto/create-contact-person.dto';
import { UpdateSupplierDto } from './dto/update-supplier.dto';
import { CreateAdvancePaymentCertificateDto } from './dto/create-advance-payment-certificate.dto';
import { UpdateAdvancePaymentCertificateDto } from './dto/update-advance-payment-certificate.dto';

type MulterFile = {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
  path?: string;
};

@Injectable()
export class SuppliersService {
  constructor(
    @Inject(DRIZZLE) private db: DrizzleDB,
    private queryBuilderService: QueryBuilderService,
    private uploaderService: UploaderService,
  ) {}

  public async create(createSupplierDto: CreateSupplierDto, user: User) {
    const [supplier] = await this.db
      .insert(suppliers)
      .values({ ...createSupplierDto, code: sql`DEFAULT`, createdBy: user.id })
      .returning();
    return supplier;
  }

  public async list(queryParams: QueryParams) {
    const { mainCategoryId, blacklisted, ...listParams } = queryParams;
    const additionalConditions = [blacklisted === 'true' ? isNotNull(suppliers.blacklistedAt) : isNull(suppliers.blacklistedAt)];

    // Suppliers who have a non-cancelled purchase order for a material in this main category.
    if (typeof mainCategoryId === 'string' && mainCategoryId.length > 0) {
      additionalConditions.push(this.purchasedMainCategoryCondition(mainCategoryId));
    }

    return await this.queryBuilderService.execute(suppliers, listParams, {
      filtering: true,
      searchableFields: ['name', 'code', 'email', 'phone', 'website', 'taxNumber', 'commercialRegistrationNumber'],
      fieldLimiting: true,
      sorting: true,
      pagination: true,
      additionalConditions,
    });
  }

  private purchasedMainCategoryCondition(mainCategoryId: string) {
    return exists(
      this.db
        .select({ id: materialPurchaseOrders.id })
        .from(materialPurchaseOrders)
        .innerJoin(
          materialPurchaseOrderItems,
          eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id),
        )
        .innerJoin(materials, eq(materialPurchaseOrderItems.materialCode, materials.code))
        .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
        .where(
          and(
            eq(materialPurchaseOrders.supplierId, suppliers.id),
            isNull(materialPurchaseOrders.cancelledAt),
            eq(materialCategorySubs.mainCategoryId, mainCategoryId),
          ),
        ),
    );
  }

  // We allow the `get` method to return a blacklisted supplier too
  public async get(id: string) {
    const supplier = await this.db.query.suppliers.findFirst({
      where: eq(suppliers.id, id),
      with: {
        createdBy: { columns: { id: true, name: true } },
        addedToBlacklistBy: { columns: { id: true, name: true } },
      },
    });
    if (!supplier)
      throw new NotFoundException(translate(`Supplier with ID ${id} does not exist.`, `لا يوجد مورد بالمعرف ${id}.`));
    return supplier;
  }

  public async update(id: string, updateSupplierDto: UpdateSupplierDto) {
    const [updatedSupplier] = await this.db
      .update(suppliers)
      .set(updateSupplierDto)
      .where(and(eq(suppliers.id, id), isNull(suppliers.blacklistedAt)))
      .returning();
    if (!updatedSupplier)
      throw new NotFoundException(translate(`Supplier with ID ${id} does not exist.`, `لا يوجد مورد بالمعرف ${id}.`));
    return updatedSupplier;
  }

  public async addToBlacklist(id: string, user: User) {
    const [updatedSupplier] = await this.db
      .update(suppliers)
      .set({ blacklistedAt: new Date(), addedToBlacklistBy: user.id })
      .where(and(eq(suppliers.id, id), isNull(suppliers.blacklistedAt)))
      .returning();

    if (!updatedSupplier) {
      const supplier = await this.db.query.suppliers.findFirst({ where: eq(suppliers.id, id), columns: { id: true } });
      if (!supplier)
        throw new NotFoundException(translate(`Supplier with ID ${id} does not exist.`, `لا يوجد مورد بالمعرف ${id}.`));
      throw new ConflictException(translate('This supplier is already blacklisted.', 'هذا المورد مدرج في القائمة السوداء بالفعل.'));
    }

    return updatedSupplier;
  }

  public async removeFromBlacklist(id: string) {
    const [updatedSupplier] = await this.db
      .update(suppliers)
      .set({ blacklistedAt: null, addedToBlacklistBy: null })
      .where(and(eq(suppliers.id, id), isNotNull(suppliers.blacklistedAt)))
      .returning();

    if (!updatedSupplier) {
      const supplier = await this.db.query.suppliers.findFirst({ where: eq(suppliers.id, id), columns: { id: true } });
      if (!supplier)
        throw new NotFoundException(translate(`Supplier with ID ${id} does not exist.`, `لا يوجد مورد بالمعرف ${id}.`));
      throw new ConflictException(translate('This supplier is not blacklisted.', 'هذا المورد غير مدرج في القائمة السوداء.'));
    }

    return updatedSupplier;
  }

  // ========================= Addresses =========================

  public async addAddress(supplierId: string, createSupplierAddressDto: CreateAddressDto) {
    await this.assertActiveSupplier(supplierId);
    const { isDefault, ...addressData } = createSupplierAddressDto;

    return await this.db.transaction(async (tx) => {
      if (isDefault) {
        await tx
          .update(supplierAddresses)
          .set({ isDefault: false })
          .where(and(eq(supplierAddresses.supplierId, supplierId), eq(supplierAddresses.isDefault, true)));
      }

      const [address] = await tx
        .insert(supplierAddresses)
        .values({ ...addressData, supplierId, isDefault: isDefault || false })
        .returning();

      return address;
    });
  }

  public async listAddresses(supplierId: string) {
    return await this.db.query.supplierAddresses.findMany({
      where: eq(supplierAddresses.supplierId, supplierId),
      orderBy: desc(supplierAddresses.isDefault),
    });
  }

  public async setDefaultAddress(supplierId: string, addressId: string) {
    await this.assertActiveSupplier(supplierId);
    const address = await this.db.query.supplierAddresses.findFirst({
      where: and(eq(supplierAddresses.id, addressId), eq(supplierAddresses.supplierId, supplierId)),
    });

    if (!address)
      throw new NotFoundException(
        translate(
          `Address with ID ${addressId} does not exist for supplier ${supplierId}.`,
          `لا يوجد عنوان بالمعرف ${addressId} للمورد ${supplierId}.`,
        ),
      );

    if (address.isDefault) return address;

    return await this.db.transaction(async (tx) => {
      await tx
        .update(supplierAddresses)
        .set({ isDefault: false })
        .where(and(eq(supplierAddresses.supplierId, supplierId), eq(supplierAddresses.isDefault, true)));

      const [updatedAddress] = await tx
        .update(supplierAddresses)
        .set({ isDefault: true })
        .where(eq(supplierAddresses.id, addressId))
        .returning();

      return updatedAddress;
    });
  }

  // ========================= Contact persons =========================

  public async addContactPerson(supplierId: string, createContactPersonDto: CreateContactPersonDto) {
    await this.assertActiveSupplier(supplierId);
    const { isPrimary, ...contactData } = createContactPersonDto;

    return await this.db.transaction(async (tx) => {
      if (isPrimary) {
        await tx
          .update(supplierContactPersons)
          .set({ isPrimary: false })
          .where(and(eq(supplierContactPersons.supplierId, supplierId), eq(supplierContactPersons.isPrimary, true)));
      }

      const [contactPerson] = await tx
        .insert(supplierContactPersons)
        .values({ ...contactData, supplierId, isPrimary: isPrimary || false })
        .returning();

      return contactPerson;
    });
  }

  public async listContactPersons(supplierId: string) {
    return await this.db.query.supplierContactPersons.findMany({
      where: eq(supplierContactPersons.supplierId, supplierId),
      orderBy: desc(supplierContactPersons.isPrimary),
    });
  }

  public async setPrimaryContactPerson(supplierId: string, contactPersonId: string) {
    await this.assertActiveSupplier(supplierId);
    const contactPerson = await this.db.query.supplierContactPersons.findFirst({
      where: and(eq(supplierContactPersons.id, contactPersonId), eq(supplierContactPersons.supplierId, supplierId)),
    });

    if (!contactPerson)
      throw new NotFoundException(
        translate(
          `Contact person with ID ${contactPersonId} does not exist for supplier ${supplierId}.`,
          `لا توجد جهة اتصال بالمعرف ${contactPersonId} للمورد ${supplierId}.`,
        ),
      );

    if (contactPerson.isPrimary) return contactPerson;

    return await this.db.transaction(async (tx) => {
      await tx
        .update(supplierContactPersons)
        .set({ isPrimary: false })
        .where(and(eq(supplierContactPersons.supplierId, supplierId), eq(supplierContactPersons.isPrimary, true)));

      const [updatedContactPerson] = await tx
        .update(supplierContactPersons)
        .set({ isPrimary: true })
        .where(eq(supplierContactPersons.id, contactPersonId))
        .returning();

      return updatedContactPerson;
    });
  }

  // ========================= Advance payment certificates =========================

  public async listAdvancePaymentCertificates(supplierId: string) {
    await this.assertSupplierExists(supplierId);
    const rows = await this.db.query.supplierAdvancePaymentCertificates.findMany({
      where: eq(supplierAdvancePaymentCertificates.supplierId, supplierId),
      orderBy: desc(supplierAdvancePaymentCertificates.validFrom),
    });
    return rows.map((row) => ({
      ...row,
      originalFilename: row.originalFilename ? decodeMulterOriginalName(row.originalFilename) : row.originalFilename,
    }));
  }

  public async addAdvancePaymentCertificate(
    supplierId: string,
    dto: CreateAdvancePaymentCertificateDto,
    file: MulterFile | undefined,
    user: User,
  ) {
    await this.assertActiveSupplier(supplierId);

    const validFrom = this.normalizeDateOnly(dto.validFrom);
    const validTo = this.normalizeDateOnly(dto.validTo);
    this.assertValidRange(validFrom, validTo);

    const noticeDate = this.normalizeOptionalDateOnly(dto.noticeDate);
    let filename: string | null = null;
    let originalFilename: string | null = null;

    if (file) {
      filename = this.uploaderService.saveFile(file, SUPPLIER_ADVANCE_PAYMENT_CERTIFICATE_SUBDIRECTORY);
      if (!filename)
        throw new BadRequestException(translate('Failed to save the file.', 'فشل حفظ الملف.'));
      originalFilename = decodeMulterOriginalName(file.originalname);
    }

    try {
      return await this.db.transaction(async (tx) => {
        await this.assertNoOverlappingCertificate(tx, supplierId, validFrom, validTo);

        const [certificate] = await tx
          .insert(supplierAdvancePaymentCertificates)
          .values({
            supplierId,
            validFrom,
            validTo,
            requestNumber: dto.requestNumber ?? null,
            officeReferenceNumber: dto.officeReferenceNumber ?? null,
            issuedNumber: dto.issuedNumber ?? null,
            noticeDate,
            notes: dto.notes ?? null,
            filename,
            originalFilename,
            createdBy: user.id,
          })
          .returning();

        return certificate;
      });
    } catch (error) {
      if (filename) this.uploaderService.deleteFile(filename, SUPPLIER_ADVANCE_PAYMENT_CERTIFICATE_SUBDIRECTORY);
      throw error;
    }
  }

  public async updateAdvancePaymentCertificate(
    supplierId: string,
    certificateId: string,
    dto: UpdateAdvancePaymentCertificateDto,
    file: MulterFile | undefined,
  ) {
    await this.assertActiveSupplier(supplierId);

    const existing = await this.getCertificateForSupplier(supplierId, certificateId);

    const validFrom = dto.validFrom != null ? this.normalizeDateOnly(dto.validFrom) : existing.validFrom;
    const validTo = dto.validTo != null ? this.normalizeDateOnly(dto.validTo) : existing.validTo;
    this.assertValidRange(validFrom, validTo);

    const noticeDate =
      dto.noticeDate !== undefined ? this.normalizeOptionalDateOnly(dto.noticeDate) : existing.noticeDate;

    const shouldRemoveFile = !!dto.removeFile && !file;
    let newFilename: string | null = null;
    let newOriginalFilename: string | null = null;

    if (file) {
      newFilename = this.uploaderService.saveFile(file, SUPPLIER_ADVANCE_PAYMENT_CERTIFICATE_SUBDIRECTORY);
      if (!newFilename)
        throw new BadRequestException(translate('Failed to save the file.', 'فشل حفظ الملف.'));
      newOriginalFilename = decodeMulterOriginalName(file.originalname);
    }

    try {
      const updated = await this.db.transaction(async (tx) => {
        await this.assertNoOverlappingCertificate(tx, supplierId, validFrom, validTo, certificateId);

        const [row] = await tx
          .update(supplierAdvancePaymentCertificates)
          .set({
            validFrom,
            validTo,
            ...(dto.requestNumber !== undefined ? { requestNumber: dto.requestNumber ?? null } : {}),
            ...(dto.officeReferenceNumber !== undefined
              ? { officeReferenceNumber: dto.officeReferenceNumber ?? null }
              : {}),
            ...(dto.issuedNumber !== undefined ? { issuedNumber: dto.issuedNumber ?? null } : {}),
            ...(dto.noticeDate !== undefined ? { noticeDate } : {}),
            ...(dto.notes !== undefined ? { notes: dto.notes ?? null } : {}),
            ...(file
              ? { filename: newFilename, originalFilename: newOriginalFilename }
              : shouldRemoveFile
                ? { filename: null, originalFilename: null }
                : {}),
          })
          .where(eq(supplierAdvancePaymentCertificates.id, certificateId))
          .returning();

        return row;
      });

      if ((file || shouldRemoveFile) && existing.filename)
        this.uploaderService.deleteFile(existing.filename, SUPPLIER_ADVANCE_PAYMENT_CERTIFICATE_SUBDIRECTORY);

      return updated;
    } catch (error) {
      if (newFilename)
        this.uploaderService.deleteFile(newFilename, SUPPLIER_ADVANCE_PAYMENT_CERTIFICATE_SUBDIRECTORY);
      throw error;
    }
  }

  public async getAdvancePaymentCertificateFile(supplierId: string, certificateId: string): Promise<StreamableFile> {
    const certificate = await this.getCertificateForSupplier(supplierId, certificateId);

    if (!certificate.filename)
      throw new NotFoundException(
        translate('This certificate has no file attached.', 'لا يوجد ملف مرفق بهذه الشهادة.'),
      );

    const filepath = this.uploaderService.getFilePath(
      certificate.filename,
      SUPPLIER_ADVANCE_PAYMENT_CERTIFICATE_SUBDIRECTORY,
    );
    if (!filepath || !existsSync(filepath))
      throw new NotFoundException(
        translate('The certificate file was not found on disk.', 'لم يتم العثور على ملف الشهادة.'),
      );

    const stream = createReadStream(filepath);
    return new StreamableFile(stream, {
      type: resolveCertificateContentType(certificate.filename),
      disposition: buildCertificateContentDisposition(certificate.originalFilename, certificate.filename),
    });
  }

  public async deleteAdvancePaymentCertificate(supplierId: string, certificateId: string) {
    await this.assertActiveSupplier(supplierId);
    const existing = await this.getCertificateForSupplier(supplierId, certificateId);

    const [deleted] = await this.db
      .delete(supplierAdvancePaymentCertificates)
      .where(eq(supplierAdvancePaymentCertificates.id, certificateId))
      .returning();

    if (existing.filename)
      this.uploaderService.deleteFile(existing.filename, SUPPLIER_ADVANCE_PAYMENT_CERTIFICATE_SUBDIRECTORY);

    return deleted;
  }

  private async getCertificateForSupplier(supplierId: string, certificateId: string) {
    const certificate = await this.db.query.supplierAdvancePaymentCertificates.findFirst({
      where: and(
        eq(supplierAdvancePaymentCertificates.id, certificateId),
        eq(supplierAdvancePaymentCertificates.supplierId, supplierId),
      ),
    });

    if (!certificate)
      throw new NotFoundException(
        translate(
          `Advance payment certificate with ID ${certificateId} does not exist for supplier ${supplierId}.`,
          `لا توجد شهادة دفعات مقدمة بالمعرف ${certificateId} للمورد ${supplierId}.`,
        ),
      );

    return certificate;
  }

  private async assertNoOverlappingCertificate(
    tx: Pick<DrizzleDB, 'query'>,
    supplierId: string,
    validFrom: string,
    validTo: string,
    excludeId?: string,
  ) {
    const conditions = [
      eq(supplierAdvancePaymentCertificates.supplierId, supplierId),
      // Inclusive date ranges overlap when fromA <= toB AND toA >= fromB
      sql`${supplierAdvancePaymentCertificates.validFrom} <= ${validTo}`,
      sql`${supplierAdvancePaymentCertificates.validTo} >= ${validFrom}`,
    ];
    if (excludeId) conditions.push(ne(supplierAdvancePaymentCertificates.id, excludeId));

    const overlapping = await tx.query.supplierAdvancePaymentCertificates.findFirst({
      where: and(...conditions),
      columns: { id: true, validFrom: true, validTo: true },
    });

    if (overlapping)
      throw new ConflictException(
        translate(
          `This certificate overlaps an existing period (${overlapping.validFrom} to ${overlapping.validTo}).`,
          `هذه الشهادة تتداخل مع فترة موجودة (${overlapping.validFrom} إلى ${overlapping.validTo}).`,
        ),
      );
  }

  private assertValidRange(validFrom: string, validTo: string) {
    if (validFrom > validTo)
      throw new BadRequestException(
        translate(
          'The validity start date must be on or before the end date.',
          'يجب أن يكون تاريخ بداية السريان في أو قبل تاريخ النهاية.',
        ),
      );
  }

  private normalizeDateOnly(value: string): string {
    const trimmed = value.trim();
    if (!/^\d{4}-\d{2}-\d{2}/.test(trimmed))
      throw new BadRequestException(translate('Invalid date format.', 'صيغة التاريخ غير صالحة.'));
    return trimmed.slice(0, 10);
  }

  private normalizeOptionalDateOnly(value: string | null | undefined): string | null {
    if (value == null || value === '') return null;
    return this.normalizeDateOnly(value);
  }

  private async assertSupplierExists(supplierId: string) {
    const supplier = await this.db.query.suppliers.findFirst({
      where: eq(suppliers.id, supplierId),
      columns: { id: true },
    });
    if (!supplier)
      throw new NotFoundException(
        translate(`Supplier with ID ${supplierId} does not exist.`, `لا يوجد مورد بالمعرف ${supplierId}.`),
      );
  }

  private async assertActiveSupplier(supplierId: string) {
    const supplier = await this.db.query.suppliers.findFirst({
      where: eq(suppliers.id, supplierId),
      columns: { id: true, blacklistedAt: true },
    });
    if (!supplier)
      throw new NotFoundException(
        translate(`Supplier with ID ${supplierId} does not exist.`, `لا يوجد مورد بالمعرف ${supplierId}.`),
      );
    if (supplier.blacklistedAt)
      throw new ConflictException(
        translate('This supplier is blacklisted and cannot be edited.', 'هذا المورد مدرج في القائمة السوداء ولا يمكن تعديله.'),
      );
  }
}

