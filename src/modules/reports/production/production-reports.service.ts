import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { and, asc, count, eq, ilike, isNull, or, sql, type SQL } from 'drizzle-orm';
import { DRIZZLE, type DrizzleDB } from 'src/database/database.constants';
import {
  productCategoryMains,
  productCategorySubs,
  productDimensions,
  products,
  productStandardBoms,
} from 'src/database/schema';
import {
  PRODUCT_BOM_STATUS_VALUES,
  PRODUCT_BOM_STATUSES,
  PRODUCT_SOURCE_TYPES,
} from 'src/utils/constants';
import type { PaginatedData, ProductBomStatus } from 'src/utils/types';
import { translate } from 'src/utils/i18n/translate';

const DEFAULT_PAGE = 1;
const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100;

type BomFollowUpParams = {
  bomStatus?: string;
  mainCategoryId?: string;
  keyword?: string;
  isStandard?: string;
  emptyOnly?: string;
  page?: string;
  limit?: string;
};

@Injectable()
export class ProductionReportsService {
  constructor(@Inject(DRIZZLE) private db: DrizzleDB) {}

  public async getBomFollowUp(params: BomFollowUpParams) {
    const filters = this.parseFilters(params);
    const { page, limit } = this.parsePagination(params);
    const offset = (page - 1) * limit;

    const lineStats = this.db
      .select({
        productDimensionId: productStandardBoms.productDimensionId,
        activeLineCount:
          sql<number>`count(*) filter (where ${productStandardBoms.noLongerUsed} = false)::int`.as(
            'active_line_count',
          ),
        discontinuedLineCount:
          sql<number>`count(*) filter (where ${productStandardBoms.noLongerUsed} = true)::int`.as(
            'discontinued_line_count',
          ),
        coveredDepartmentCount: sql<number>`count(distinct ${productStandardBoms.productionSubDepartment}) filter (
          where ${productStandardBoms.noLongerUsed} = false
            and ${productStandardBoms.productionSubDepartment} is not null
        )::int`.as('covered_department_count'),
      })
      .from(productStandardBoms)
      .groupBy(productStandardBoms.productDimensionId)
      .as('line_stats');

    const baseConditions = this.buildBaseConditions(filters, lineStats);

    const [overviewRow] = await this.db
      .select({
        totalDimensions: count(productDimensions.id).mapWith(Number),
        draftCount: sql<number>`count(*) filter (where ${productDimensions.bomStatus} = ${PRODUCT_BOM_STATUSES.DRAFT})::int`,
        inReviewCount: sql<number>`count(*) filter (where ${productDimensions.bomStatus} = ${PRODUCT_BOM_STATUSES.IN_REVIEW})::int`,
        readyCount: sql<number>`count(*) filter (where ${productDimensions.bomStatus} = ${PRODUCT_BOM_STATUSES.READY})::int`,
        emptyBomCount: sql<number>`count(*) filter (where coalesce(${lineStats.activeLineCount}, 0) = 0)::int`,
        standardCount: sql<number>`count(*) filter (where ${productDimensions.isStandard} = true)::int`,
        nonStandardCount: sql<number>`count(*) filter (where ${productDimensions.isStandard} = false)::int`,
      })
      .from(productDimensions)
      .innerJoin(products, eq(productDimensions.productCode, products.code))
      .innerJoin(productCategorySubs, eq(products.subCategoryId, productCategorySubs.id))
      .innerJoin(productCategoryMains, eq(productCategorySubs.mainCategoryId, productCategoryMains.id))
      .leftJoin(lineStats, eq(lineStats.productDimensionId, productDimensions.id))
      .where(and(...baseConditions));

    const totalDimensions = overviewRow?.totalDimensions ?? 0;
    const draftCount = overviewRow?.draftCount ?? 0;
    const inReviewCount = overviewRow?.inReviewCount ?? 0;
    const readyCount = overviewRow?.readyCount ?? 0;
    const readyPercent = totalDimensions > 0 ? Math.round((readyCount / totalDimensions) * 1000) / 10 : 0;

    const byCategory = await this.db
      .select({
        mainCategoryId: productCategoryMains.id,
        mainCategoryTitle: productCategoryMains.title,
        draftCount: sql<number>`count(*) filter (where ${productDimensions.bomStatus} = ${PRODUCT_BOM_STATUSES.DRAFT})::int`,
        inReviewCount: sql<number>`count(*) filter (where ${productDimensions.bomStatus} = ${PRODUCT_BOM_STATUSES.IN_REVIEW})::int`,
        readyCount: sql<number>`count(*) filter (where ${productDimensions.bomStatus} = ${PRODUCT_BOM_STATUSES.READY})::int`,
        totalCount: count(productDimensions.id).mapWith(Number),
      })
      .from(productDimensions)
      .innerJoin(products, eq(productDimensions.productCode, products.code))
      .innerJoin(productCategorySubs, eq(products.subCategoryId, productCategorySubs.id))
      .innerJoin(productCategoryMains, eq(productCategorySubs.mainCategoryId, productCategoryMains.id))
      .leftJoin(lineStats, eq(lineStats.productDimensionId, productDimensions.id))
      .where(and(...baseConditions))
      .groupBy(productCategoryMains.id, productCategoryMains.title)
      .orderBy(asc(productCategoryMains.title));

    const statusOrder = sql`case ${productDimensions.bomStatus}
      when ${PRODUCT_BOM_STATUSES.DRAFT} then 0
      when ${PRODUCT_BOM_STATUSES.IN_REVIEW} then 1
      when ${PRODUCT_BOM_STATUSES.READY} then 2
      else 3
    end`;

    const rows = await this.db
      .select({
        dimensionId: productDimensions.id,
        productCode: products.code,
        productTitle: products.title,
        mainCategoryId: productCategoryMains.id,
        mainCategoryTitle: productCategoryMains.title,
        subCategoryId: productCategorySubs.id,
        subCategoryTitle: productCategorySubs.title,
        length: productDimensions.length,
        depth: productDimensions.depth,
        diameter: productDimensions.diameter,
        height: productDimensions.height,
        isStandard: productDimensions.isStandard,
        bomStatus: productDimensions.bomStatus,
        activeLineCount: sql<number>`coalesce(${lineStats.activeLineCount}, 0)::int`,
        discontinuedLineCount: sql<number>`coalesce(${lineStats.discontinuedLineCount}, 0)::int`,
        coveredDepartmentCount: sql<number>`coalesce(${lineStats.coveredDepartmentCount}, 0)::int`,
      })
      .from(productDimensions)
      .innerJoin(products, eq(productDimensions.productCode, products.code))
      .innerJoin(productCategorySubs, eq(products.subCategoryId, productCategorySubs.id))
      .innerJoin(productCategoryMains, eq(productCategorySubs.mainCategoryId, productCategoryMains.id))
      .leftJoin(lineStats, eq(lineStats.productDimensionId, productDimensions.id))
      .where(and(...baseConditions))
      .orderBy(statusOrder, asc(products.code), asc(productDimensions.height), asc(productDimensions.id))
      .limit(limit)
      .offset(offset);

    const totalPages = Math.max(1, Math.ceil(totalDimensions / limit));
    const dimensions: PaginatedData<(typeof rows)[number]> = {
      results: rows.length,
      pagination: {
        page,
        limit,
        totalRecords: totalDimensions,
        totalPages,
        hasNextPage: page < totalPages,
        hasPreviousPage: page > 1,
      },
      data: rows,
    };

    return {
      overview: {
        totalDimensions,
        draftCount,
        inReviewCount,
        readyCount,
        readyPercent,
        emptyBomCount: overviewRow?.emptyBomCount ?? 0,
        standardCount: overviewRow?.standardCount ?? 0,
        nonStandardCount: overviewRow?.nonStandardCount ?? 0,
      },
      byCategory,
      dimensions,
    };
  }

  private parseFilters(params: BomFollowUpParams) {
    const bomStatus = this.parseBomStatus(params.bomStatus);
    const mainCategoryId = params.mainCategoryId?.trim() || undefined;
    const keyword = params.keyword?.trim() || undefined;
    const isStandard = this.parseOptionalBoolean(params.isStandard, 'isStandard');
    const emptyOnly = this.parseOptionalBoolean(params.emptyOnly, 'emptyOnly') === true;

    return { bomStatus, mainCategoryId, keyword, isStandard, emptyOnly };
  }

  private parsePagination(params: BomFollowUpParams) {
    const page = Math.max(1, Number(params.page) || DEFAULT_PAGE);
    const rawLimit = Number(params.limit) || DEFAULT_LIMIT;
    const limit = Math.min(MAX_LIMIT, Math.max(1, rawLimit));
    return { page, limit };
  }

  private parseBomStatus(value?: string): ProductBomStatus | undefined {
    if (!value?.trim()) return undefined;
    if (!(PRODUCT_BOM_STATUS_VALUES as readonly string[]).includes(value)) {
      throw new BadRequestException(
        translate(`Invalid BOM status: ${value}.`, `حالة قائمة المواد غير صالحة: ${value}.`),
      );
    }
    return value as ProductBomStatus;
  }

  private parseOptionalBoolean(value: string | undefined, field: string): boolean | undefined {
    if (value == null || value === '') return undefined;
    if (value === 'true' || value === '1') return true;
    if (value === 'false' || value === '0') return false;
    throw new BadRequestException(
      translate(`Invalid ${field} value.`, `قيمة ${field} غير صالحة.`),
    );
  }

  private buildBaseConditions(
    filters: {
      bomStatus?: ProductBomStatus;
      mainCategoryId?: string;
      keyword?: string;
      isStandard?: boolean;
      emptyOnly: boolean;
    },
    lineStats: {
      activeLineCount: unknown;
    },
  ): SQL[] {
    const conditions: SQL[] = [
      isNull(products.deletedAt),
      eq(products.sourceType, PRODUCT_SOURCE_TYPES.MANUFACTURED),
    ];

    if (filters.bomStatus) {
      conditions.push(eq(productDimensions.bomStatus, filters.bomStatus));
    }
    if (filters.mainCategoryId) {
      conditions.push(eq(productCategoryMains.id, filters.mainCategoryId));
    }
    if (filters.keyword) {
      const pattern = `%${filters.keyword}%`;
      conditions.push(or(ilike(products.code, pattern), ilike(products.title, pattern))!);
    }
    if (filters.isStandard !== undefined) {
      conditions.push(eq(productDimensions.isStandard, filters.isStandard));
    }
    if (filters.emptyOnly) {
      conditions.push(sql`coalesce(${lineStats.activeLineCount}, 0) = 0`);
    }

    return conditions;
  }
}
