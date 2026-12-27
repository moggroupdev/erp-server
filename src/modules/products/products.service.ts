import { randomInt, randomUUID } from 'crypto';
import { createReadStream, existsSync } from 'fs';
import { and, asc, count, desc, eq, ilike, inArray, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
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
  contractItems,
  inquiryItems,
  offerItems,
  previewItems,
  productCategorySubs,
  productDimensionDrawings,
  productDimensions,
  productProductionRoutes,
  productStandardBoms,
  products,
} from 'src/database/schema';
import archiver from 'archiver';
import { PRODUCT_DIMENSION_DRAWING_KINDS, type ProductDimensionDrawingKind } from 'src/utils/constants';
import { QueryParams, User, UserWithRoleWithPermissions } from 'src/utils/types';
import { translate } from 'src/utils/i18n/translate';
import { QueryBuilderService } from 'src/utils/services/query-builder.service';
import { UploaderService } from 'src/utils/services/uploader.service';
import {
  PRODUCT_DIMENSION_DRAWING_SUBDIRECTORY,
  buildDrawingContentDisposition,
  buildUniqueArchiveEntryName,
  getDrawingKind,
  resolveDrawingContentType,
  resolveDrawingExtension,
} from 'src/utils/helpers/product-dimension-drawing-file';
import { decodeMulterOriginalName } from 'src/utils/helpers/supplier-advance-payment-certificate-file';
import { CreateProductDimensionDrawingDto, UpdateProductDimensionDrawingDto } from './dto/product-dimension-drawing.dto';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { CreateProductDimensionDto } from './dto/create-product-dimension.dto';
import { UpdateProductDimensionDto } from './dto/update-product-dimension.dto';
import { DeleteProductDimensionDto } from './dto/delete-product-dimension.dto';
import { SetProductProductionRoutesDto } from './dto/set-product-production-routes.dto';
import { SetProductPricingFactorDto } from './dto/set-product-pricing-factor.dto';
import { ExportProductsExcelQueryDto } from './dto/export-products-excel-query.dto';
import { omitPricingFactorIfUnauthorized } from './product-pricing-factor.helper';
import { buildProductsCatalogWorkbook } from './products-excel';

export type MulterFile = {
  fieldname: string;
  originalname: string;
  encoding: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
  path?: string;
};

type ProductDimensionDeleteImpact = {
  canDelete: boolean;
  bomItemCount: number;
  totalReferenceCount: number;
  groups: { key: 'bom_items' | 'inquiry_items' | 'preview_items' | 'offer_items' | 'contract_items'; count: number }[];
};

@Injectable()
export class ProductsService {
  constructor(
    @Inject(DRIZZLE) private db: DrizzleDB,
    private queryBuilderService: QueryBuilderService,
    private uploaderService: UploaderService,
  ) {}

  public async create(createProductDto: CreateProductDto, user: User) {
    const code = await this.generateUniqueCode();
    const [product] = await this.db
      .insert(products)
      .values({ ...createProductDto, code, createdBy: user.id })
      .returning();
    return omitPricingFactorIfUnauthorized(product, user as UserWithRoleWithPermissions);
  }

  public async list(queryParams: QueryParams, user: User) {
    const result = await this.queryBuilderService.execute(products, queryParams, {
      filtering: true,
      searchableFields: ['code', 'title', 'description'],
      fieldLimiting: true,
      sorting: true,
      pagination: true,
      withRelations: { dimensions: true },
      additionalConditions: [isNull(products.deletedAt)],
      joinFilters: {
        mainCategoryId: {
          localColumn: products.subCategoryId,
          relatedIdColumn: productCategorySubs.id,
          relatedTable: productCategorySubs,
          relatedFilterColumn: productCategorySubs.mainCategoryId,
        },
      },
    });

    return {
      ...result,
      data: result.data.map((product) =>
        omitPricingFactorIfUnauthorized(product as { pricingFactor?: unknown }, user as UserWithRoleWithPermissions),
      ),
    };
  }

  public async exportCatalogExcel(query: ExportProductsExcelQueryDto = {}): Promise<StreamableFile> {
    const { keyword, mainCategoryId, subCategoryId, sourceType, ...columns } = query;
    const conditions: SQL[] = [isNull(products.deletedAt)];

    if (keyword) {
      conditions.push(
        or(ilike(products.code, `%${keyword}%`), ilike(products.title, `%${keyword}%`), ilike(products.description, `%${keyword}%`))!,
      );
    }
    if (subCategoryId) conditions.push(eq(products.subCategoryId, subCategoryId));
    if (sourceType) conditions.push(eq(products.sourceType, sourceType));
    if (mainCategoryId) {
      conditions.push(
        inArray(
          products.subCategoryId,
          this.db
            .select({ id: productCategorySubs.id })
            .from(productCategorySubs)
            .where(eq(productCategorySubs.mainCategoryId, mainCategoryId)),
        ),
      );
    }

    const catalogProducts = await this.db.query.products.findMany({
      where: and(...conditions),
      with: {
        dimensions: true,
        subCategory: { with: { mainCategory: true } },
      },
      orderBy: asc(products.title),
    });

    const buffer = await buildProductsCatalogWorkbook(catalogProducts, columns);
    return new StreamableFile(buffer, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: 'attachment; filename="products-catalog.xlsx"',
      length: buffer.length,
    });
  }

  // We allow the `get` method to return a deleted product too
  public async get(code: string, user: User) {
    const product = await this.db.query.products.findFirst({
      where: eq(products.code, code),
      with: { createdBy: { columns: { id: true, name: true } } },
    });
    if (!product)
      throw new NotFoundException(translate(`Product with code ${code} does not exist.`, `لا يوجد منتج بالكود ${code}.`));
    return omitPricingFactorIfUnauthorized(product, user as UserWithRoleWithPermissions);
  }

  public async update(code: string, updateProductDto: UpdateProductDto, user: User) {
    const [updatedProduct] = await this.db
      .update(products)
      .set(updateProductDto)
      .where(and(eq(products.code, code), isNull(products.deletedAt)))
      .returning();
    if (!updatedProduct)
      throw new NotFoundException(translate(`Product with code ${code} does not exist.`, `لا يوجد منتج بالكود ${code}.`));
    return omitPricingFactorIfUnauthorized(updatedProduct, user as UserWithRoleWithPermissions);
  }

  public async setPricingFactor(code: string, dto: SetProductPricingFactorDto) {
    const [updatedProduct] = await this.db
      .update(products)
      .set({ pricingFactor: dto.pricingFactor })
      .where(and(eq(products.code, code), isNull(products.deletedAt)))
      .returning();
    if (!updatedProduct)
      throw new NotFoundException(translate(`Product with code ${code} does not exist.`, `لا يوجد منتج بالكود ${code}.`));
    return updatedProduct;
  }

  // ========================= Dimensions =========================

  public async addDimension(productCode: string, createProductDimensionDto: CreateProductDimensionDto, user: User) {
    const { isStandard, ...dimensionData } = createProductDimensionDto;
    await this.assertDimensionMeasurementsUnique(productCode, dimensionData);

    try {
      const [dimension] = await this.db
        .insert(productDimensions)
        .values({ ...dimensionData, productCode, isStandard: isStandard || false, createdBy: user.id })
        .returning();

      return dimension;
    } catch (error) {
      if (this.isUniqueViolation(error)) throw this.dimensionMeasurementsConflict();
      throw error;
    }
  }

  public async listDimensions(productCode: string) {
    const dimensions = await this.db.query.productDimensions.findMany({
      where: eq(productDimensions.productCode, productCode),
      orderBy: desc(productDimensions.isStandard),
    });
    if (dimensions.length === 0) return [];

    const bomCounts = await this.db
      .select({ dimensionId: productStandardBoms.productDimensionId })
      .from(productStandardBoms)
      .where(
        inArray(
          productStandardBoms.productDimensionId,
          dimensions.map((dimension) => dimension.id),
        ),
      )
      .groupBy(productStandardBoms.productDimensionId);
    const withBom = new Set(bomCounts.map((row) => row.dimensionId));

    return dimensions.map((dimension) => ({ ...dimension, hasBomItems: withBom.has(dimension.id) }));
  }

  public async updateDimension(
    productCode: string,
    dimensionId: string,
    updateProductDimensionDto: UpdateProductDimensionDto,
  ) {
    const { length, depth, diameter, height, isStandard, notes } = updateProductDimensionDto;
    // Unset XOR side is cleared so switching rectangular <-> cylindrical satisfies the DB check.
    const patch: Partial<typeof productDimensions.$inferInsert> = {
      length: length ?? null,
      depth: depth ?? null,
      diameter: diameter ?? null,
      height,
    };
    if (isStandard != null) patch.isStandard = isStandard;
    if (notes !== undefined) patch.notes = notes;

    await this.assertDimensionMeasurementsUnique(
      productCode,
      { length: patch.length ?? null, depth: patch.depth ?? null, diameter: patch.diameter ?? null, height },
      dimensionId,
    );

    try {
      const [updatedDimension] = await this.db
        .update(productDimensions)
        .set(patch)
        .where(and(eq(productDimensions.id, dimensionId), eq(productDimensions.productCode, productCode)))
        .returning();

      if (!updatedDimension) throw this.dimensionNotFound(dimensionId, productCode);

      return updatedDimension;
    } catch (error) {
      if (error instanceof NotFoundException) throw error;
      if (this.isUniqueViolation(error)) throw this.dimensionMeasurementsConflict();
      throw error;
    }
  }

  public async getDimensionDeleteImpact(productCode: string, dimensionId: string): Promise<ProductDimensionDeleteImpact> {
    return await this.collectDimensionDeleteImpact(productCode, dimensionId);
  }

  public async deleteDimension(productCode: string, dimensionId: string, dto: DeleteProductDimensionDto) {
    if (dto.confirmationCode.trim() !== productCode) {
      throw new BadRequestException(
        translate('Confirmation code does not match the product code.', 'رمز التأكيد لا يطابق كود المنتج.'),
      );
    }

    try {
      const drawingFilenames = await this.db.transaction(async (tx) => {
        // Re-check on the same connection so the impact and DELETE stay aligned.
        const impact = await this.collectDimensionDeleteImpact(productCode, dimensionId, tx);
        if (!impact.canDelete) throw this.dimensionDeleteBlocked(impact);

        // Drawings never block delete; they go with the dimension.
        const drawings = await tx
          .delete(productDimensionDrawings)
          .where(eq(productDimensionDrawings.productDimensionId, dimensionId))
          .returning({ storedFilename: productDimensionDrawings.storedFilename });

        const [deleted] = await tx
          .delete(productDimensions)
          .where(and(eq(productDimensions.id, dimensionId), eq(productDimensions.productCode, productCode)))
          .returning({ id: productDimensions.id });
        if (!deleted) throw this.dimensionNotFound(dimensionId, productCode);
        return drawings.map((drawing) => drawing.storedFilename);
      });

      // Unlink only after commit so a rollback never loses files.
      for (const filename of drawingFilenames)
        this.uploaderService.deleteFile(filename, PRODUCT_DIMENSION_DRAWING_SUBDIRECTORY);
    } catch (error) {
      if (error instanceof ConflictException || error instanceof NotFoundException) throw error;
      // Race: a new reference appeared between the impact check and the DELETE.
      const candidate = error as { code?: string; cause?: { code?: string } } | null;
      if (candidate?.code === '23503' || candidate?.cause?.code === '23503') {
        throw new ConflictException(
          translate(
            `Cannot delete dimension ${dimensionId}: it is still used elsewhere.`,
            `لا يمكن حذف المقاس ${dimensionId}: ما زال مستخدماً في مواضع أخرى.`,
          ),
        );
      }
      throw error;
    }
  }

  // ========================= Dimension drawings =========================

  public async listDrawings(productCode: string, dimensionId: string) {
    await this.assertDimensionExists(productCode, dimensionId);
    return await this.db.query.productDimensionDrawings.findMany({
      where: eq(productDimensionDrawings.productDimensionId, dimensionId),
      columns: { storedFilename: false },
      orderBy: asc(productDimensionDrawings.createdAt),
    });
  }

  public async addDrawing(
    productCode: string,
    dimensionId: string,
    dto: CreateProductDimensionDrawingDto,
    file: MulterFile | undefined,
    user: User,
  ) {
    await this.assertDimensionExists(productCode, dimensionId);

    if (!file) throw new BadRequestException(translate('A drawing file is required.', 'ملف الرسم مطلوب.'));
    const extension = resolveDrawingExtension(file.originalname);
    if (!extension) throw new BadRequestException(translate('This file type is not allowed.', 'نوع الملف غير مسموح به.'));

    const storedFilename = this.uploaderService.saveFile(
      file,
      PRODUCT_DIMENSION_DRAWING_SUBDIRECTORY,
      `${randomUUID()}${extension}`,
    );
    if (!storedFilename) throw new BadRequestException(translate('Failed to save the file.', 'فشل حفظ الملف.'));

    try {
      const [drawing] = await this.db
        .insert(productDimensionDrawings)
        .values({
          productDimensionId: dimensionId,
          title: dto.title,
          originalFilename: decodeMulterOriginalName(file.originalname),
          storedFilename,
          createdBy: user.id,
        })
        .returning();
      return this.toDrawingResponse(drawing);
    } catch (error) {
      this.uploaderService.deleteFile(storedFilename, PRODUCT_DIMENSION_DRAWING_SUBDIRECTORY);
      throw error;
    }
  }

  public async updateDrawingTitle(
    productCode: string,
    dimensionId: string,
    drawingId: string,
    dto: UpdateProductDimensionDrawingDto,
  ) {
    await this.getDrawing(productCode, dimensionId, drawingId);
    const [updated] = await this.db
      .update(productDimensionDrawings)
      .set({ title: dto.title })
      .where(eq(productDimensionDrawings.id, drawingId))
      .returning();
    return this.toDrawingResponse(updated);
  }

  public async deleteDrawing(productCode: string, dimensionId: string, drawingId: string) {
    const existing = await this.getDrawing(productCode, dimensionId, drawingId);
    await this.db.delete(productDimensionDrawings).where(eq(productDimensionDrawings.id, drawingId));
    this.uploaderService.deleteFile(existing.storedFilename, PRODUCT_DIMENSION_DRAWING_SUBDIRECTORY);
  }

  public async getDrawingFile(productCode: string, dimensionId: string, drawingId: string): Promise<StreamableFile> {
    const drawing = await this.getDrawing(productCode, dimensionId, drawingId);
    const filepath = this.uploaderService.getFilePath(drawing.storedFilename, PRODUCT_DIMENSION_DRAWING_SUBDIRECTORY);
    if (!filepath || !existsSync(filepath))
      throw new NotFoundException(translate('The drawing file was not found on disk.', 'لم يتم العثور على ملف الرسم.'));

    return new StreamableFile(createReadStream(filepath), {
      type: resolveDrawingContentType(drawing.storedFilename),
      disposition: buildDrawingContentDisposition(drawing.originalFilename, drawing.storedFilename),
    });
  }

  public async getDrawingsArchive(
    productCode: string,
    dimensionId: string,
    kind: ProductDimensionDrawingKind,
  ): Promise<StreamableFile> {
    await this.assertDimensionExists(productCode, dimensionId);
    const drawings = await this.db.query.productDimensionDrawings.findMany({
      where: eq(productDimensionDrawings.productDimensionId, dimensionId),
      orderBy: asc(productDimensionDrawings.createdAt),
    });

    const usedNames = new Set<string>();
    const entries: { filepath: string; name: string }[] = [];
    for (const drawing of drawings) {
      if (kind !== PRODUCT_DIMENSION_DRAWING_KINDS.ALL && getDrawingKind(drawing.storedFilename) !== kind) continue;
      const filepath = this.uploaderService.getFilePath(drawing.storedFilename, PRODUCT_DIMENSION_DRAWING_SUBDIRECTORY);
      if (!filepath || !existsSync(filepath)) continue;
      entries.push({
        filepath,
        name: buildUniqueArchiveEntryName(drawing.originalFilename, drawing.storedFilename, usedNames),
      });
    }

    if (entries.length === 0)
      throw new NotFoundException(translate('No drawings found to download.', 'لا توجد رسومات للتنزيل.'));

    // PDFs and images are already compressed, so a fast level is enough.
    const archive = archiver('zip', { zlib: { level: 1 } });
    for (const entry of entries) archive.file(entry.filepath, { name: entry.name });
    void archive.finalize();

    return new StreamableFile(archive, {
      type: 'application/zip',
      disposition: buildDrawingContentDisposition(`${productCode}-drawings-${kind}.zip`, 'archive.zip'),
    });
  }

  /** The stored (disk) name is internal; clients download through the file endpoint. */
  private toDrawingResponse(drawing: typeof productDimensionDrawings.$inferSelect) {
    return {
      id: drawing.id,
      productDimensionId: drawing.productDimensionId,
      title: drawing.title,
      originalFilename: drawing.originalFilename,
      createdAt: drawing.createdAt,
      createdBy: drawing.createdBy,
    };
  }

  private async assertDimensionExists(productCode: string, dimensionId: string) {
    const dimension = await this.db.query.productDimensions.findFirst({
      where: and(eq(productDimensions.id, dimensionId), eq(productDimensions.productCode, productCode)),
      columns: { id: true },
    });
    if (!dimension) throw this.dimensionNotFound(dimensionId, productCode);
  }

  private async getDrawing(productCode: string, dimensionId: string, drawingId: string) {
    await this.assertDimensionExists(productCode, dimensionId);
    const drawing = await this.db.query.productDimensionDrawings.findFirst({
      where: and(eq(productDimensionDrawings.id, drawingId), eq(productDimensionDrawings.productDimensionId, dimensionId)),
    });
    if (!drawing)
      throw new NotFoundException(
        translate(
          `Drawing with ID ${drawingId} does not exist for dimension ${dimensionId}.`,
          `لا يوجد رسم بالمعرف ${drawingId} للمقاس ${dimensionId}.`,
        ),
      );
    return drawing;
  }

  // ========================= Production Routes =========================

  public async setProductionRoutes(productCode: string, setProductProductionRoutesDto: SetProductProductionRoutesDto) {
    const { routes } = setProductProductionRoutesDto;

    const totalPercentage = routes.reduce((sum, route) => sum + route.completionPercentage, 0);
    if (totalPercentage !== 100) {
      throw new ConflictException(
        translate(
          `Completion percentages for product ${productCode} must sum to 100% (got ${totalPercentage}%).`,
          `يجب أن مجموع نسب الإنجاز للمنتج ${productCode} يساوي 100% (المجموع: ${totalPercentage}%).`,
        ),
      );
    }

    const seenSubDepartments = new Set<string>();
    const seenSequenceOrders = new Set<number>();
    for (const route of routes) {
      if (seenSubDepartments.has(route.productionSubDepartment)) {
        throw new ConflictException(
          translate(
            `Duplicate production department \`${route.productionSubDepartment}\` in routes.`,
            `قسم الانتاج \`${route.productionSubDepartment}\` مكرر في المسارات.`,
          ),
        );
      }
      if (seenSequenceOrders.has(route.sequenceOrder)) {
        throw new ConflictException(
          translate(
            `Duplicate sequence order \`${route.sequenceOrder}\` in routes.`,
            `ترتيب التسلسل \`${route.sequenceOrder}\` مكرر في المسارات.`,
          ),
        );
      }
      seenSubDepartments.add(route.productionSubDepartment);
      seenSequenceOrders.add(route.sequenceOrder);
    }

    return await this.db.transaction(async (tx) => {
      const existingRows = await tx.query.productProductionRoutes.findMany({
        where: eq(productProductionRoutes.productCode, productCode),
      });

      const existingByDepartment = new Map(existingRows.map((row) => [row.productionSubDepartment, row]));
      const incomingDepartments = new Set(routes.map((route) => route.productionSubDepartment));

      const toDeleteIds = existingRows
        .filter((row) => !incomingDepartments.has(row.productionSubDepartment))
        .map((row) => row.id);

      const toInsert = routes.filter((route) => !existingByDepartment.has(route.productionSubDepartment));

      const toUpdate = routes.flatMap((route) => {
        const existing = existingByDepartment.get(route.productionSubDepartment);
        if (!existing) return [];

        const sequenceChanged = existing.sequenceOrder !== route.sequenceOrder;
        const percentageChanged = existing.completionPercentage !== route.completionPercentage;
        if (!sequenceChanged && !percentageChanged) return [];

        return [
          {
            id: existing.id,
            sequenceOrder: route.sequenceOrder,
            completionPercentage: route.completionPercentage,
            sequenceChanged,
          },
        ];
      });

      if (toDeleteIds.length > 0)
        await tx.delete(productProductionRoutes).where(inArray(productProductionRoutes.id, toDeleteIds));

      // Move changed sequences aside first so a swap stays unique on (product_code, sequence_order).
      const sequenceChanges = toUpdate.filter((row) => row.sequenceChanged);
      const tempSequenceBase =
        Math.max(0, ...existingRows.map((row) => row.sequenceOrder), ...routes.map((route) => route.sequenceOrder)) + 1;

      for (const [index, row] of sequenceChanges.entries()) {
        await tx
          .update(productProductionRoutes)
          .set({ sequenceOrder: tempSequenceBase + index })
          .where(eq(productProductionRoutes.id, row.id));
      }

      const updatedRows: (typeof existingRows)[number][] = [];
      for (const row of toUpdate) {
        const [updated] = await tx
          .update(productProductionRoutes)
          .set({ sequenceOrder: row.sequenceOrder, completionPercentage: row.completionPercentage })
          .where(eq(productProductionRoutes.id, row.id))
          .returning();
        if (updated) updatedRows.push(updated);
      }

      const insertedRows =
        toInsert.length > 0
          ? await tx
              .insert(productProductionRoutes)
              .values(toInsert.map((route) => ({ ...route, productCode })))
              .returning()
          : [];

      const updatedIds = new Set(updatedRows.map((row) => row.id));
      const unchangedRows = existingRows.filter(
        (row) => incomingDepartments.has(row.productionSubDepartment) && !updatedIds.has(row.id),
      );

      return [...unchangedRows, ...updatedRows, ...insertedRows].sort((a, b) => a.sequenceOrder - b.sequenceOrder);
    });
  }

  public async listProductionRoutes(productCode: string) {
    return await this.db.query.productProductionRoutes.findMany({
      where: eq(productProductionRoutes.productCode, productCode),
      orderBy: asc(productProductionRoutes.sequenceOrder),
    });
  }

  // ============================== PRIVATE METHODS ==============================

  private dimensionMeasurementsConflict() {
    return new ConflictException(
      translate(
        'This product already has a dimension with the same measurements.',
        'هذا المنتج لديه مقاس بنفس الأبعاد بالفعل.',
      ),
    );
  }

  private isUniqueViolation(error: unknown) {
    const candidate = error as { code?: string; cause?: { code?: string } } | null;
    return candidate?.code === '23505' || candidate?.cause?.code === '23505';
  }

  private async assertDimensionMeasurementsUnique(
    productCode: string,
    measurements: {
      length?: number | string | null;
      depth?: number | string | null;
      diameter?: number | string | null;
      height: number | string;
    },
    excludeId?: string,
  ) {
    const existing = await this.db.query.productDimensions.findFirst({
      where: and(
        eq(productDimensions.productCode, productCode),
        measurements.length == null
          ? isNull(productDimensions.length)
          : sql`${productDimensions.length} = ${measurements.length}`,
        measurements.depth == null
          ? isNull(productDimensions.depth)
          : sql`${productDimensions.depth} = ${measurements.depth}`,
        measurements.diameter == null
          ? isNull(productDimensions.diameter)
          : sql`${productDimensions.diameter} = ${measurements.diameter}`,
        sql`${productDimensions.height} = ${measurements.height}`,
        excludeId ? ne(productDimensions.id, excludeId) : undefined,
      ),
      columns: { id: true },
    });
    if (existing) throw this.dimensionMeasurementsConflict();
  }

  private dimensionNotFound(dimensionId: string, productCode: string) {
    return new NotFoundException(
      translate(
        `Dimension with ID ${dimensionId} does not exist for product ${productCode}.`,
        `لا يوجد مقاس بالمعرف ${dimensionId} للمنتج ${productCode}.`,
      ),
    );
  }

  private dimensionDeleteBlocked(impact: ProductDimensionDeleteImpact) {
    if (impact.bomItemCount > 0) {
      return new ConflictException(
        translate(
          'Cannot delete a dimension that has BOM items. Remove its BOM first.',
          'لا يمكن حذف مقاس يحتوي على بنود قائمة مواد. احذف قائمة المواد أولاً.',
        ),
      );
    }
    return new ConflictException(
      translate(
        'Cannot delete a dimension that is used on inquiries, previews, offers, or contracts.',
        'لا يمكن حذف مقاس مستخدم في الاستفسارات أو المعاينات أو العروض أو العقود.',
      ),
    );
  }

  /** Hardcoded dimension usage inventory for delete preview / delete guard. Keep in sync with FKs to product_dimensions.id. */
  private async collectDimensionDeleteImpact(
    productCode: string,
    dimensionId: string,
    db: DrizzleDB = this.db,
  ): Promise<ProductDimensionDeleteImpact> {
    const dimension = await db.query.productDimensions.findFirst({
      where: and(eq(productDimensions.id, dimensionId), eq(productDimensions.productCode, productCode)),
      columns: { id: true },
    });
    if (!dimension) throw this.dimensionNotFound(dimensionId, productCode);

    const countFor = async (table: PgTable, column: PgColumn) => {
      const [row] = await db.select({ total: count() }).from(table).where(eq(column, dimensionId));
      return row?.total ?? 0;
    };

    const [bomItemCount, inquiryItemCount, previewItemCount, offerItemCount, contractItemCount] = await Promise.all([
      countFor(productStandardBoms, productStandardBoms.productDimensionId),
      countFor(inquiryItems, inquiryItems.productDimensionId),
      countFor(previewItems, previewItems.productDimensionId),
      countFor(offerItems, offerItems.productDimensionId),
      countFor(contractItems, contractItems.productDimensionId),
    ]);

    const groups = [
      { key: 'bom_items', count: bomItemCount },
      { key: 'inquiry_items', count: inquiryItemCount },
      { key: 'preview_items', count: previewItemCount },
      { key: 'offer_items', count: offerItemCount },
      { key: 'contract_items', count: contractItemCount },
    ].filter((group) => group.count > 0) as ProductDimensionDeleteImpact['groups'];

    const totalReferenceCount = groups.reduce((sum, group) => sum + group.count, 0);
    return { canDelete: totalReferenceCount === 0, bomItemCount, totalReferenceCount, groups };
  }

  private async generateUniqueCode(): Promise<string> {
    for (let attempt = 0; attempt < 1000; attempt++) {
      const code = String(randomInt(100_000, 1_000_000));
      const existing = await this.db.query.products.findFirst({ where: eq(products.code, code), columns: { code: true } });
      if (!existing) return code;
    }
    throw new Error('Failed to generate a unique 6-digit product code after 1000 attempts.');
  }
}
