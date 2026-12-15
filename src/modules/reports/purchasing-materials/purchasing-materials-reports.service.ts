import { BadRequestException, Inject, Injectable, NotFoundException, StreamableFile } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DRIZZLE, type DrizzleDB } from 'src/database/database.constants';
import {
  buildRequisitionFollowUpExcelFilename,
  buildRequisitionFollowUpWorkbook,
} from './requisition-follow-up-excel';
import {
  inventoryTransactions,
  materialCategoryMains,
  materialCategorySubs,
  materialPurchaseOrderItemRequisitionItems,
  materialPurchaseOrderItems,
  materialPurchaseOrders,
  materialPurchaseReceiptItems,
  materialPurchaseReceipts,
  materialPurchaseRequisitionItems,
  materialPurchaseRequisitions,
  materials,
  materialUnitConversions,
  suppliers,
  users,
} from 'src/database/schema';
import {
  APPROVAL_DECISIONS,
  AVERAGE_PRICE_GAP_CAUSES,
  AVERAGE_PRICE_GAP_DIRECTIONS,
  PRICE_OUTLIER_CAUSES,
  PRODUCTION_SUB_DEPARTMENT_VALUES,
} from 'src/utils/constants';
import type { MaterialUnitConversionSummary } from 'src/utils/extras/material-unit-conversions-extra';
import {
  convertUnitPrice,
  getKnownConversionFactorToBase,
  resolveConversionFactor,
  toBaseQuantity,
} from 'src/utils/helpers/unit-conversion';
import { translate } from 'src/utils/i18n/translate';
import type {
  ApprovalDecision,
  AveragePriceGapCause,
  AveragePriceGapDirection,
  MaterialUnit,
  PriceOutlierCause,
  ProductionSubDepartment,
} from 'src/utils/types';

const VALID_GROUP_BY = ['month', 'quarter', 'year'] as const;
type GroupBy = (typeof VALID_GROUP_BY)[number];

const TOP_MATERIALS_LIMIT = 10;
const TOP_ORDERS_LIMIT = 10;

const PRICE_OUTLIER_NEIGHBOUR_WINDOW = 3;
const PRICE_OUTLIER_MIN_PRICED_LINES = 3;
const PRICE_OUTLIER_DEFAULT_THRESHOLD = 2;
const PRICE_OUTLIER_MIN_THRESHOLD = 1.05;
const PRICE_OUTLIER_RATIO_TOLERANCE = 0.1;
const PRICE_OUTLIER_DECIMAL_TYPO_FACTORS = [10, 100, 1000];

// Qualify MPO id explicitly. In single-table selects Drizzle emits bare "id", which
// resolves to supplier_invoices.id / items.id inside these correlated subqueries.
const materialPurchaseOrderIdRef = sql.raw('"material_purchase_orders"."id"');
const invoiceTotalPurchases = sql`(
  select coalesce(sum(si.total_purchases), 0)
  from supplier_invoices si
  where si.material_purchase_order_id = ${materialPurchaseOrderIdRef}
)`;
const orderInvoiceNumbers = sql<(string | null)[]>`(
  select coalesce(array_agg(si.invoice_number order by si.issued_at desc nulls last, si.created_at desc), '{}')
  from supplier_invoices si
  where si.material_purchase_order_id = ${materialPurchaseOrderIdRef}
)`;
const orderLatestInvoiceIssuedAt = sql<Date | null>`(
  select max(si.issued_at)
  from supplier_invoices si
  where si.material_purchase_order_id = ${materialPurchaseOrderIdRef}
)`;
const orderHasInvoiceTotals = sql`exists (
  select 1
  from supplier_invoices si
  where si.material_purchase_order_id = ${materialPurchaseOrderIdRef}
    and si.total_purchases is not null
)`;
const orderLinesTotal = sql`(
  select coalesce(sum(i.quantity_ordered * i.unit_price), 0)
  from material_purchase_order_items i
  where i.material_purchase_order_id = ${materialPurchaseOrderIdRef}
)`;
const allocatedInvoiceSpend = sql`${invoiceTotalPurchases} * (${materialPurchaseOrderItems.quantityOrdered} * ${materialPurchaseOrderItems.unitPrice}) / nullif(${orderLinesTotal}, 0)`;

/** Convert a line's quantity_ordered into the material's base unit (1 when selected unit is base). */
const quantityOrderedInBase = sql`${materialPurchaseOrderItems.quantityOrdered} * coalesce(
  (
    select muc.conversion_factor_to_base
    from material_unit_conversions muc
    where muc.material_code = ${materialPurchaseOrderItems.materialCode}
      and muc.unit = ${materialPurchaseOrderItems.unitOfMeasurementSelected}
  ),
  case
    when ${materialPurchaseOrderItems.unitOfMeasurementSelected} = (
      select m.unit_of_measurement from materials m where m.code = ${materialPurchaseOrderItems.materialCode}
    ) then 1
    else null
  end
)`;

/** Convert a line's unit_price into price-per-base-unit. */
const unitPriceInBase = sql`${materialPurchaseOrderItems.unitPrice} / nullif(
  coalesce(
    (
      select muc.conversion_factor_to_base
      from material_unit_conversions muc
      where muc.material_code = ${materialPurchaseOrderItems.materialCode}
        and muc.unit = ${materialPurchaseOrderItems.unitOfMeasurementSelected}
    ),
    case
      when ${materialPurchaseOrderItems.unitOfMeasurementSelected} = (
        select m.unit_of_measurement from materials m where m.code = ${materialPurchaseOrderItems.materialCode}
      ) then 1
      else null
    end
  ),
  0
)`;

type PriceOutlierSourceRow = {
  itemId: string;
  materialCode: string;
  materialTitle: string;
  orderId: string;
  orderCode: string;
  orderDate: Date;
  supplierId: string;
  supplierName: string;
  invoiceNumbers: (string | null)[] | null;
  enteredUnit: MaterialUnit;
  enteredUnitPrice: unknown;
  unitPriceInBase: unknown;
};

function toInvoiceNumbers(value: (string | null)[] | null | undefined): string[] {
  return (value ?? []).filter((n): n is string => n != null);
}

function toFinitePositiveNumber(value: unknown): number | null {
  if (value == null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function ratioMatchesExpected(ratio: number, expected: number, tolerance = PRICE_OUTLIER_RATIO_TOLERANCE): boolean {
  if (!(expected > 0) || !(ratio > 0)) return false;
  return Math.abs(ratio - expected) / expected <= tolerance;
}

/** Shared ratio matching: decimal typo (10/100/1000) or a unit conversion factor. */
function classifySharedPriceRatioCause(ratio: number, conversionFactors: number[]): 'decimal_typo' | 'unit_mismatch' | null {
  for (const factor of PRICE_OUTLIER_DECIMAL_TYPO_FACTORS) {
    if (ratioMatchesExpected(ratio, factor) || ratioMatchesExpected(ratio, 1 / factor)) {
      return PRICE_OUTLIER_CAUSES.DECIMAL_TYPO;
    }
  }

  for (const factor of conversionFactors) {
    if (ratioMatchesExpected(ratio, factor) || ratioMatchesExpected(ratio, 1 / factor)) {
      return PRICE_OUTLIER_CAUSES.UNIT_MISMATCH;
    }
  }

  return null;
}

function classifyPriceOutlierCause(ratio: number, conversionFactors: number[]): PriceOutlierCause {
  return classifySharedPriceRatioCause(ratio, conversionFactors) ?? PRICE_OUTLIER_CAUSES.SPIKE;
}

function classifyAveragePriceGapCause(ratio: number, conversionFactors: number[]): AveragePriceGapCause {
  return classifySharedPriceRatioCause(ratio, conversionFactors) ?? AVERAGE_PRICE_GAP_CAUSES.DRIFT;
}

function toMissingConversionFlag(row: PriceOutlierSourceRow) {
  return {
    itemId: row.itemId,
    materialCode: row.materialCode,
    materialTitle: row.materialTitle,
    orderId: row.orderId,
    orderCode: row.orderCode,
    orderDate: row.orderDate,
    supplierId: row.supplierId,
    supplierName: row.supplierName,
    invoiceNumbers: toInvoiceNumbers(row.invoiceNumbers),
    enteredUnit: row.enteredUnit,
    enteredUnitPrice: Number(row.enteredUnitPrice),
    referenceMedian: null,
    ratio: null,
    cause: PRICE_OUTLIER_CAUSES.MISSING_CONVERSION,
    severity: Number.POSITIVE_INFINITY,
  };
}

@Injectable()
export class PurchasingMaterialsReportsService {
  constructor(@Inject(DRIZZLE) private db: DrizzleDB) {}

  public async getSpendingSummary(params: { from?: string; to?: string; groupBy?: string }) {
    const groupBy = this.parseGroupBy(params.groupBy);
    const dateRange = this.buildDateRange(params.from, params.to);

    const [overview, byPeriod, bySupplier, byMaterial, byMainCategory, topOrders] = await Promise.all([
      this.getOverview(dateRange),
      this.getByPeriod(dateRange, groupBy),
      this.getBySupplier(dateRange),
      this.getByMaterial(dateRange, TOP_MATERIALS_LIMIT),
      this.getByMainCategory(dateRange),
      this.getTopOrders(dateRange, TOP_ORDERS_LIMIT),
    ]);

    return { overview, byPeriod, bySupplier, byMaterial, byMainCategory, topOrders };
  }

  public async getPriceHistory(params: { materialCode: string; from?: string; to?: string }) {
    const [material] = await this.db
      .select({ code: materials.code, title: materials.title, unitOfMeasurement: materials.unitOfMeasurement })
      .from(materials)
      .where(eq(materials.code, params.materialCode))
      .limit(1);

    if (!material) {
      throw new NotFoundException(
        translate(
          `Material with code ${params.materialCode} does not exist.`,
          `لا توجد مادة بالرمز ${params.materialCode}.`,
        ),
      );
    }

    const dateRange = this.buildDateRange(params.from, params.to);
    const baseWhere = this.notCancelledWithDateRange(dateRange);

    const rows = await this.db
      .select({
        orderId: materialPurchaseOrders.id,
        orderCode: materialPurchaseOrders.code,
        orderDate: materialPurchaseOrders.createdAt,
        supplierId: suppliers.id,
        supplierName: suppliers.name,
        invoiceNumbers: orderInvoiceNumbers,
        unitPrice: unitPriceInBase,
        quantityOrdered: quantityOrderedInBase,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(suppliers, eq(materialPurchaseOrders.supplierId, suppliers.id))
      .where(and(baseWhere, eq(materialPurchaseOrderItems.materialCode, params.materialCode)))
      .orderBy(asc(materialPurchaseOrders.createdAt));

    const entries = rows.map((r) => ({
      orderId: r.orderId,
      orderCode: r.orderCode,
      orderDate: r.orderDate,
      supplierId: r.supplierId,
      supplierName: r.supplierName,
      invoiceNumbers: toInvoiceNumbers(r.invoiceNumbers),
      unitPrice: Number(r.unitPrice),
      quantityOrdered: Number(r.quantityOrdered),
    }));

    const prices = entries.map((e) => e.unitPrice);
    const minPrice = prices.length > 0 ? Math.min(...prices) : 0;
    const maxPrice = prices.length > 0 ? Math.max(...prices) : 0;
    const avgPrice = prices.length > 0 ? prices.reduce((s, p) => s + p, 0) / prices.length : 0;
    const changePercentage =
      prices.length >= 2 && prices[0] !== 0 ? ((prices[prices.length - 1] - prices[0]) / prices[0]) * 100 : 0;

    const [materialWithConversions] = await this.attachUnitConversions([{ ...material, materialCode: material.code }]);

    return {
      material: {
        code: materialWithConversions.code,
        title: materialWithConversions.title,
        unitOfMeasurement: materialWithConversions.unitOfMeasurement,
        unitConversions: materialWithConversions.unitConversions,
      },
      entries,
      summary: { minPrice, maxPrice, avgPrice, changePercentage },
    };
  }

  public async getPriceOutliers(params: { from?: string; to?: string; threshold?: string }) {
    const threshold = this.parsePriceOutlierThreshold(params.threshold);
    const dateRange = this.buildDateRange(params.from, params.to);

    const rows = await this.db
      .select({
        itemId: materialPurchaseOrderItems.id,
        materialCode: materialPurchaseOrderItems.materialCode,
        materialTitle: materials.title,
        orderId: materialPurchaseOrders.id,
        orderCode: materialPurchaseOrders.code,
        orderDate: materialPurchaseOrders.createdAt,
        supplierId: suppliers.id,
        supplierName: suppliers.name,
        invoiceNumbers: orderInvoiceNumbers,
        enteredUnit: materialPurchaseOrderItems.unitOfMeasurementSelected,
        enteredUnitPrice: materialPurchaseOrderItems.unitPrice,
        unitPriceInBase,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(suppliers, eq(materialPurchaseOrders.supplierId, suppliers.id))
      .innerJoin(materials, eq(materialPurchaseOrderItems.materialCode, materials.code))
      .where(isNull(materialPurchaseOrders.cancelledAt))
      .orderBy(asc(materialPurchaseOrderItems.materialCode), asc(materialPurchaseOrders.createdAt));

    const conversionsByCode = await this.loadConversionFactorsByMaterial(
      rows.map((row) => row.materialCode),
    );

    type FlaggedRow = {
      itemId: string;
      materialCode: string;
      materialTitle: string;
      orderId: string;
      orderCode: string;
      orderDate: Date;
      supplierId: string;
      supplierName: string;
      invoiceNumbers: string[];
      enteredUnit: MaterialUnit;
      enteredUnitPrice: number;
      referenceMedian: number | null;
      ratio: number | null;
      cause: PriceOutlierCause;
      severity: number;
    };

    const flagged: FlaggedRow[] = [];
    let index = 0;

    while (index < rows.length) {
      const materialCode = rows[index].materialCode;
      const groupStart = index;
      while (index < rows.length && rows[index].materialCode === materialCode) index += 1;
      const group = rows.slice(groupStart, index);

      const priced: { row: (typeof rows)[number]; price: number }[] = [];

      for (const row of group) {
        const price = toFinitePositiveNumber(row.unitPriceInBase);
        if (price == null) {
          flagged.push(toMissingConversionFlag(row));
          continue;
        }
        priced.push({ row, price });
      }

      if (priced.length < PRICE_OUTLIER_MIN_PRICED_LINES) continue;

      const conversionFactors = conversionsByCode.get(materialCode) ?? [];

      for (let i = 0; i < priced.length; i += 1) {
        const neighbours = priced
          .slice(Math.max(0, i - PRICE_OUTLIER_NEIGHBOUR_WINDOW), i)
          .concat(priced.slice(i + 1, i + 1 + PRICE_OUTLIER_NEIGHBOUR_WINDOW))
          .map((item) => item.price);

        if (neighbours.length === 0) continue;

        const referenceMedian = median(neighbours);
        if (referenceMedian == null || referenceMedian <= 0) continue;

        const { row, price } = priced[i];
        const ratio = price / referenceMedian;
        if (!Number.isFinite(ratio) || ratio <= 0) continue;
        if (ratio < threshold && ratio > 1 / threshold) continue;

        const enteredUnitPrice = toFinitePositiveNumber(row.enteredUnitPrice);
        if (enteredUnitPrice == null) continue;

        flagged.push({
          itemId: row.itemId,
          materialCode: row.materialCode,
          materialTitle: row.materialTitle,
          orderId: row.orderId,
          orderCode: row.orderCode,
          orderDate: row.orderDate,
          supplierId: row.supplierId,
          supplierName: row.supplierName,
          invoiceNumbers: toInvoiceNumbers(row.invoiceNumbers),
          enteredUnit: row.enteredUnit,
          enteredUnitPrice,
          // Median is computed in base units, then expressed in this line's entered unit.
          referenceMedian: referenceMedian * (enteredUnitPrice / price),
          ratio,
          cause: classifyPriceOutlierCause(ratio, conversionFactors),
          severity: Math.abs(Math.log10(ratio)),
        });
      }
    }

    const inRange = flagged.filter((row) => {
      if (dateRange.from && row.orderDate < dateRange.from) return false;
      if (dateRange.to && row.orderDate > dateRange.to) return false;
      return true;
    });

    inRange.sort((a, b) => b.severity - a.severity || b.orderDate.getTime() - a.orderDate.getTime());

    const legacyByItemId = await this.getInventoryTransactionLegacyNumbersByOrderItemIds(
      inRange.map((row) => row.itemId),
    );

    const byCause: Record<PriceOutlierCause, number> = {
      decimal_typo: 0,
      unit_mismatch: 0,
      spike: 0,
      missing_conversion: 0,
    };
    const materialsAffected = new Set<string>();
    for (const row of inRange) {
      byCause[row.cause] += 1;
      materialsAffected.add(row.materialCode);
    }

    return {
      summary: {
        flaggedCount: inRange.length,
        materialsAffected: materialsAffected.size,
        byCause,
      },
      rows: inRange.map(({ severity: _severity, ...row }) => ({
        ...row,
        inventoryTransactionLegacyNumbers: legacyByItemId.get(row.itemId) ?? [],
      })),
    };
  }

  public async getAveragePriceGaps(params: { from?: string; to?: string; threshold?: string }) {
    const threshold = this.parsePriceOutlierThreshold(params.threshold);
    const dateRange = this.buildDateRange(params.from, params.to);

    const pricedConvertibleLine = sql`${unitPriceInBase} is not null
      and ${quantityOrderedInBase} is not null
      and ${quantityOrderedInBase} > 0
      and ${unitPriceInBase} > 0`;
    const totalQtySql = sql`coalesce(sum(${quantityOrderedInBase}) filter (where ${pricedConvertibleLine}), 0)`;
    const totalSpendSql = sql`coalesce(sum(${quantityOrderedInBase} * ${unitPriceInBase}) filter (where ${pricedConvertibleLine}), 0)`;
    const weightedAvgSql = sql`${totalSpendSql} / nullif(${totalQtySql}, 0)`;
    const lineCountSql = sql`count(*) filter (where ${pricedConvertibleLine})`;
    const gapRatioSql = sql`greatest(
      ${materials.unitPrice} / nullif(${weightedAvgSql}, 0),
      ${weightedAvgSql} / nullif(${materials.unitPrice}, 0)
    )`;

    const aggregated = await this.db
      .select({
        materialCode: materials.code,
        materialTitle: materials.title,
        unitOfMeasurement: materials.unitOfMeasurement,
        unitPrice: materials.unitPrice,
        weightedAveragePurchasePrice: weightedAvgSql,
        lineCount: lineCountSql,
        totalQuantityPurchased: totalQtySql,
        ratio: gapRatioSql,
      })
      .from(materials)
      .innerJoin(materialPurchaseOrderItems, eq(materialPurchaseOrderItems.materialCode, materials.code))
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .where(and(isNull(materials.deletedAt), sql`${materials.unitPrice} > 0`, this.notCancelledWithDateRange(dateRange)))
      .groupBy(materials.code, materials.title, materials.unitOfMeasurement, materials.unitPrice)
      .having(and(sql`${lineCountSql} > 0`, sql`${weightedAvgSql} > 0`, sql`${gapRatioSql} >= ${threshold}`))
      .orderBy(desc(gapRatioSql));

    const conversionsByCode = await this.loadConversionFactorsByMaterial(aggregated.map((row) => row.materialCode));

    const byCause: Record<AveragePriceGapCause, number> = {
      decimal_typo: 0,
      unit_mismatch: 0,
      drift: 0,
    };
    let aboveCount = 0;
    let belowCount = 0;

    const rows = aggregated.map((row) => {
      const unitPrice = Number(row.unitPrice);
      const weightedAveragePurchasePrice = Number(row.weightedAveragePurchasePrice);
      const ratio = Number(row.ratio);
      const direction: AveragePriceGapDirection =
        unitPrice >= weightedAveragePurchasePrice ? AVERAGE_PRICE_GAP_DIRECTIONS.ABOVE : AVERAGE_PRICE_GAP_DIRECTIONS.BELOW;
      const cause = classifyAveragePriceGapCause(ratio, conversionsByCode.get(row.materialCode) ?? []);

      byCause[cause] += 1;
      if (direction === AVERAGE_PRICE_GAP_DIRECTIONS.ABOVE) aboveCount += 1;
      else belowCount += 1;

      return {
        materialCode: row.materialCode,
        materialTitle: row.materialTitle,
        unitOfMeasurement: row.unitOfMeasurement,
        unitPrice,
        weightedAveragePurchasePrice,
        ratio,
        lineCount: Number(row.lineCount),
        totalQuantityPurchased: Number(row.totalQuantityPurchased),
        cause,
      };
    });

    return {
      summary: {
        flaggedCount: rows.length,
        aboveCount,
        belowCount,
        byCause,
      },
      rows,
    };
  }

  public async getCategoryStats(params: { mainCategoryId: string; from?: string; to?: string }) {
    const [category] = await this.db
      .select({ id: materialCategoryMains.id, title: materialCategoryMains.title })
      .from(materialCategoryMains)
      .where(eq(materialCategoryMains.id, params.mainCategoryId))
      .limit(1);

    if (!category) {
      throw new NotFoundException(
        translate(
          `Material main category with ID ${params.mainCategoryId} does not exist.`,
          `لا توجد فئة مواد رئيسية بالمعرف ${params.mainCategoryId}.`,
        ),
      );
    }

    const dateRange = this.buildDateRange(params.from, params.to);
    const scopedWhere = and(
      this.notCancelledWithDateRange(dateRange),
      eq(materialCategorySubs.mainCategoryId, params.mainCategoryId),
    )!;

    const [overview, categorySubCategories, categorySuppliers, categoryOrders, categoryMaterials] = await Promise.all([
      this.getCategoryOverview(scopedWhere),
      this.getCategoryBySubCategory(scopedWhere),
      this.getCategoryBySupplier(scopedWhere),
      this.getCategoryOrders(scopedWhere),
      this.getCategoryTopMaterials(scopedWhere),
    ]);

    return {
      category,
      overview,
      subCategories: categorySubCategories,
      suppliers: categorySuppliers,
      orders: categoryOrders,
      materials: categoryMaterials,
    };
  }

  public async getSubCategoryStats(params: { subCategoryId: string; from?: string; to?: string }) {
    const [subCategory] = await this.db
      .select({
        id: materialCategorySubs.id,
        title: materialCategorySubs.title,
        mainCategoryId: materialCategoryMains.id,
        mainCategoryTitle: materialCategoryMains.title,
      })
      .from(materialCategorySubs)
      .innerJoin(materialCategoryMains, eq(materialCategorySubs.mainCategoryId, materialCategoryMains.id))
      .where(eq(materialCategorySubs.id, params.subCategoryId))
      .limit(1);

    if (!subCategory) {
      throw new NotFoundException(
        translate(
          `Material subcategory with ID ${params.subCategoryId} does not exist.`,
          `لا توجد فئة مواد فرعية بالمعرف ${params.subCategoryId}.`,
        ),
      );
    }

    const dateRange = this.buildDateRange(params.from, params.to);
    const scopedWhere = and(
      this.notCancelledWithDateRange(dateRange),
      eq(materials.subCategoryId, params.subCategoryId),
    )!;

    const [overview, categorySuppliers, categoryOrders, categoryMaterials] = await Promise.all([
      this.getCategoryOverview(scopedWhere),
      this.getCategoryBySupplier(scopedWhere),
      this.getCategoryOrders(scopedWhere),
      this.getCategoryTopMaterials(scopedWhere),
    ]);

    return {
      subCategory,
      overview,
      suppliers: categorySuppliers,
      orders: categoryOrders,
      materials: categoryMaterials,
    };
  }

  public async getTotalAmountMismatches(params: { from?: string; to?: string }) {
    const dateRange = this.buildDateRange(params.from, params.to);
    const dateWhere = this.notCancelledWithDateRange(dateRange);
    const absoluteDifference = sql`abs(${materialPurchaseOrders.totalAmount} - ${invoiceTotalPurchases})`;
    const mismatchCondition = sql`${orderHasInvoiceTotals} and ${absoluteDifference} >= greatest(abs(${materialPurchaseOrders.totalAmount}), abs(${invoiceTotalPurchases})) * 0.01`;

    const [mismatchRows, missingInvoiceTotalRows] = await Promise.all([
      this.db
        .select({
          orderId: materialPurchaseOrders.id,
          orderCode: materialPurchaseOrders.code,
          invoiceNumbers: orderInvoiceNumbers,
          supplierId: suppliers.id,
          supplierName: suppliers.name,
          calculatedTotalAmount: materialPurchaseOrders.totalAmount,
          invoiceTotalPurchases: invoiceTotalPurchases,
          createdAt: materialPurchaseOrders.createdAt,
          completedAt: materialPurchaseOrders.completedAt,
        })
        .from(materialPurchaseOrders)
        .innerJoin(suppliers, eq(materialPurchaseOrders.supplierId, suppliers.id))
        .where(and(dateWhere, mismatchCondition))
        .orderBy(desc(absoluteDifference), desc(materialPurchaseOrders.createdAt)),
      this.db
        .select({
          orderId: materialPurchaseOrders.id,
          orderCode: materialPurchaseOrders.code,
          invoiceNumbers: orderInvoiceNumbers,
          supplierId: suppliers.id,
          supplierName: suppliers.name,
          calculatedTotalAmount: materialPurchaseOrders.totalAmount,
          createdAt: materialPurchaseOrders.createdAt,
          completedAt: materialPurchaseOrders.completedAt,
        })
        .from(materialPurchaseOrders)
        .innerJoin(suppliers, eq(materialPurchaseOrders.supplierId, suppliers.id))
        .where(
          and(
            dateWhere,
            isNotNull(materialPurchaseOrders.completedAt),
            sql`not ${orderHasInvoiceTotals}`,
          ),
        )
        .orderBy(desc(materialPurchaseOrders.completedAt), desc(materialPurchaseOrders.createdAt)),
    ]);

    const orders = mismatchRows.map((r) => {
      const calculatedTotalAmount = Number(r.calculatedTotalAmount);
      const invoiceTotalPurchasesValue = Number(r.invoiceTotalPurchases);
      return {
        orderId: r.orderId,
        orderCode: r.orderCode,
        invoiceNumbers: (r.invoiceNumbers ?? []).filter((n): n is string => n != null),
        supplierId: r.supplierId,
        supplierName: r.supplierName,
        calculatedTotalAmount,
        invoiceTotalPurchases: invoiceTotalPurchasesValue,
        difference: calculatedTotalAmount - invoiceTotalPurchasesValue,
        createdAt: r.createdAt,
        completedAt: r.completedAt,
      };
    });

    const completedWithoutInvoiceTotal = missingInvoiceTotalRows.map((r) => ({
      orderId: r.orderId,
      orderCode: r.orderCode,
      invoiceNumbers: (r.invoiceNumbers ?? []).filter((n): n is string => n != null),
      supplierId: r.supplierId,
      supplierName: r.supplierName,
      calculatedTotalAmount: Number(r.calculatedTotalAmount),
      createdAt: r.createdAt,
      completedAt: r.completedAt!,
    }));

    const mismatchCount = orders.length;
    const totalCalculatedAmount = orders.reduce((sum, row) => sum + row.calculatedTotalAmount, 0);
    const totalInvoicePurchases = orders.reduce((sum, row) => sum + row.invoiceTotalPurchases, 0);
    const totalDifference = orders.reduce((sum, row) => sum + Math.abs(row.difference), 0);
    const missingInvoiceTotalCount = completedWithoutInvoiceTotal.length;
    const missingInvoiceTotalCalculatedAmount = completedWithoutInvoiceTotal.reduce(
      (sum, row) => sum + row.calculatedTotalAmount,
      0,
    );

    return {
      overview: {
        mismatchCount,
        totalCalculatedAmount,
        totalInvoicePurchases,
        totalDifference,
        missingInvoiceTotalCount,
        missingInvoiceTotalCalculatedAmount,
      },
      orders,
      completedWithoutInvoiceTotal,
    };
  }

  public async getSupplierStats(params: { supplierId: string; from?: string; to?: string; groupBy?: string }) {
    const [supplier] = await this.db
      .select({ id: suppliers.id, code: suppliers.code, name: suppliers.name })
      .from(suppliers)
      .where(eq(suppliers.id, params.supplierId))
      .limit(1);

    if (!supplier) {
      throw new NotFoundException(
        translate(`Supplier with ID ${params.supplierId} does not exist.`, `لا يوجد مورد بالمعرف ${params.supplierId}.`),
      );
    }

    const groupBy = this.parseGroupBy(params.groupBy);
    const dateRange = this.buildDateRange(params.from, params.to);
    const scopedWhere = and(
      this.notCancelledWithDateRange(dateRange),
      eq(materialPurchaseOrders.supplierId, params.supplierId),
    )!;

    const [overview, byPeriod, supplierCategories, supplierSubCategories, supplierOrders, supplierMaterials] =
      await Promise.all([
        this.getSupplierOverview(scopedWhere),
        this.getSupplierByPeriod(scopedWhere, groupBy),
        this.getSupplierByMainCategory(scopedWhere),
        this.getSupplierBySubCategory(scopedWhere),
        this.getSupplierOrders(scopedWhere),
        this.getSupplierMaterials(scopedWhere),
      ]);

    return {
      supplier,
      overview,
      byPeriod,
      categories: supplierCategories,
      subCategories: supplierSubCategories,
      orders: supplierOrders,
      materials: supplierMaterials,
    };
  }

  public async getSupplierComparison(params: {
    supplierAId: string;
    supplierBId: string;
    from?: string;
    to?: string;
  }) {
    const supplierAId = params.supplierAId?.trim();
    const supplierBId = params.supplierBId?.trim();

    if (!supplierAId || !supplierBId) {
      throw new BadRequestException(
        translate('Both suppliers are required for comparison.', 'يلزم اختيار موردين للمقارنة.'),
      );
    }

    if (supplierAId === supplierBId) {
      throw new BadRequestException(
        translate('Select two different suppliers to compare.', 'اختر موردين مختلفين للمقارنة.'),
      );
    }

    const supplierRows = await this.db
      .select({ id: suppliers.id, code: suppliers.code, name: suppliers.name })
      .from(suppliers)
      .where(inArray(suppliers.id, [supplierAId, supplierBId]));

    const supplierA = supplierRows.find((row) => row.id === supplierAId);
    const supplierB = supplierRows.find((row) => row.id === supplierBId);

    if (!supplierA) {
      throw new NotFoundException(
        translate(`Supplier with ID ${supplierAId} does not exist.`, `لا يوجد مورد بالمعرف ${supplierAId}.`),
      );
    }
    if (!supplierB) {
      throw new NotFoundException(
        translate(`Supplier with ID ${supplierBId} does not exist.`, `لا يوجد مورد بالمعرف ${supplierBId}.`),
      );
    }

    const dateRange = this.buildDateRange(params.from, params.to);
    const scopedWhere = and(
      this.notCancelledWithDateRange(dateRange),
      inArray(materialPurchaseOrders.supplierId, [supplierAId, supplierBId]),
    )!;
    // Skip lines with no base-unit conversion so price/qty aggregates stay undistorted.
    const convertibleLine = sql`${unitPriceInBase} is not null
      and ${quantityOrderedInBase} is not null
      and ${quantityOrderedInBase} > 0
      and ${unitPriceInBase} > 0`;
    const convertibleWhere = and(scopedWhere, convertibleLine)!;

    const [overviewBySupplier, materialRows, lastPriceRows] = await Promise.all([
      this.getComparisonOverviewBySupplier(scopedWhere),
      this.getComparisonMaterialsBySupplier(convertibleWhere),
      this.getLastPurchasePriceBySupplierAndMaterial(convertibleWhere),
    ]);

    const lastPriceByKey = new Map(
      lastPriceRows.map((row) => [
        `${row.supplierId}:${row.materialCode}`,
        {
          lastUnitPrice: Number(row.lastUnitPrice),
          lastPurchasedAt: row.lastPurchasedAt,
        },
      ]),
    );

    type SideAgg = {
      materialCode: string;
      materialTitle: string;
      unitOfMeasurement: string;
      quantity: number;
      avgUnitPrice: number;
      orderCount: number;
      lastUnitPrice: number | null;
      lastPurchasedAt: Date | null;
    };

    const bySupplier = new Map<string, Map<string, SideAgg>>();
    for (const row of materialRows) {
      const quantity = Number(row.quantity);
      const lineValue = Number(row.lineValue);
      const side: SideAgg = {
        materialCode: row.materialCode,
        materialTitle: row.materialTitle,
        unitOfMeasurement: row.unitOfMeasurement,
        quantity,
        avgUnitPrice: quantity > 0 ? lineValue / quantity : 0,
        orderCount: Number(row.orderCount),
        lastUnitPrice: null,
        lastPurchasedAt: null,
      };
      const last = lastPriceByKey.get(`${row.supplierId}:${row.materialCode}`);
      if (last) {
        side.lastUnitPrice = last.lastUnitPrice;
        side.lastPurchasedAt = last.lastPurchasedAt;
      }

      const supplierMap = bySupplier.get(row.supplierId) ?? new Map<string, SideAgg>();
      supplierMap.set(row.materialCode, side);
      bySupplier.set(row.supplierId, supplierMap);
    }

    const materialsA = bySupplier.get(supplierAId) ?? new Map<string, SideAgg>();
    const materialsB = bySupplier.get(supplierBId) ?? new Map<string, SideAgg>();

    const codesA = new Set(materialsA.keys());
    const codesB = new Set(materialsB.keys());
    const mutualCodes = [...codesA].filter((code) => codesB.has(code));

    const mutualItemsRaw = mutualCodes.map((materialCode) => {
      const a = materialsA.get(materialCode)!;
      const b = materialsB.get(materialCode)!;
      const avgA = a.avgUnitPrice;
      const avgB = b.avgUnitPrice;
      const equal = Math.abs(avgA - avgB) < 1e-9;
      const cheaper: 'a' | 'b' | 'equal' = equal ? 'equal' : avgA < avgB ? 'a' : 'b';
      const lower = Math.min(avgA, avgB);
      const higher = Math.max(avgA, avgB);
      const priceGapPercent = equal || lower === 0 ? 0 : ((higher - lower) / lower) * 100;
      const potentialSavings = equal
        ? 0
        : cheaper === 'a'
          ? b.quantity * (avgB - avgA)
          : a.quantity * (avgA - avgB);

      return {
        materialCode,
        materialTitle: a.materialTitle,
        unitOfMeasurement: a.unitOfMeasurement,
        a: {
          quantity: a.quantity,
          avgUnitPrice: avgA,
          lastUnitPrice: a.lastUnitPrice,
          lastPurchasedAt: a.lastPurchasedAt,
          orderCount: a.orderCount,
        },
        b: {
          quantity: b.quantity,
          avgUnitPrice: avgB,
          lastUnitPrice: b.lastUnitPrice,
          lastPurchasedAt: b.lastPurchasedAt,
          orderCount: b.orderCount,
        },
        cheaper,
        priceGapPercent,
        potentialSavings,
      };
    });

    mutualItemsRaw.sort((left, right) => right.priceGapPercent - left.priceGapPercent);

    const mutualItems = await this.attachUnitConversions(mutualItemsRaw);
    const totalPotentialSavings = mutualItems.reduce((sum, row) => sum + row.potentialSavings, 0);

    const overviewA = overviewBySupplier.get(supplierAId) ?? { totalSpend: 0, orderCount: 0 };
    const overviewB = overviewBySupplier.get(supplierBId) ?? { totalSpend: 0, orderCount: 0 };

    return {
      suppliers: {
        a: {
          id: supplierA.id,
          code: supplierA.code,
          name: supplierA.name,
          totalSpend: overviewA.totalSpend,
          orderCount: overviewA.orderCount,
          materialCount: materialsA.size,
        },
        b: {
          id: supplierB.id,
          code: supplierB.code,
          name: supplierB.name,
          totalSpend: overviewB.totalSpend,
          orderCount: overviewB.orderCount,
          materialCount: materialsB.size,
        },
      },
      counts: {
        mutual: mutualItems.length,
        onlyA: [...codesA].filter((code) => !codesB.has(code)).length,
        onlyB: [...codesB].filter((code) => !codesA.has(code)).length,
      },
      totalPotentialSavings,
      mutualItems,
    };
  }

  public async getRequisitionFollowUp(params: {
    productionSubDepartment?: string;
    forStock?: boolean;
    from?: string;
    to?: string;
  }) {
    const forStock = params.forStock === true;
    const productionSubDepartment = params.productionSubDepartment?.trim() || undefined;

    if (forStock && productionSubDepartment) {
      throw new BadRequestException(
        translate(
          'Choose either stock or a production sub-department, not both.',
          'اختر إما المخزون أو قسم إنتاج فرعي، وليس كليهما.',
        ),
      );
    }

    if (!forStock) {
      if (
        !productionSubDepartment ||
        !(PRODUCTION_SUB_DEPARTMENT_VALUES as readonly string[]).includes(productionSubDepartment)
      ) {
        throw new BadRequestException(
          translate(
            'A valid production sub-department or stock filter is required.',
            'قسم الإنتاج الفرعي صالح أو فلتر المخزون مطلوب.',
          ),
        );
      }
    }

    const dept = forStock ? null : (productionSubDepartment as ProductionSubDepartment);
    const loaded = await this.loadRequisitionFollowUpLines({
      productionSubDepartment: dept ?? undefined,
      forStock: forStock || undefined,
      from: params.from,
      to: params.to,
      approvedOnly: true,
    });

    let requestedValue = 0;
    let orderedValue = 0;
    let receivedValue = 0;

    const items = loaded.map((row) => {
      if (row.requestedValue != null) requestedValue += row.requestedValue;
      if (row.orderedValue != null) orderedValue += row.orderedValue;
      if (row.receivedValue != null) receivedValue += row.receivedValue;

      return {
        requisitionItemId: row.requisitionItemId,
        requisitionId: row.requisitionId,
        requisitionCode: row.requisitionCode,
        materialCode: row.materialCode,
        materialTitle: row.materialTitle,
        unitOfMeasurementSelected: row.unitOfMeasurementSelected,
        quantityRequested: row.quantityRequested,
        quantityOrdered: row.quantityOrdered,
        quantityReceived: row.quantityReceived,
        lastPurchasePrice: row.lastPurchasePrice,
        requestedValue: row.requestedValue,
        orderedValue: row.orderedValue,
        receivedValue: row.receivedValue,
        notes: row.itemNotes?.trim() || row.requisitionNotes || null,
      };
    });

    return {
      forStock,
      productionSubDepartment: dept,
      items,
      totals: { requestedValue, orderedValue, receivedValue },
      missingPriceCount: items.filter((item) => item.lastPurchasePrice == null).length,
    };
  }

  public async downloadRequisitionFollowUpExcel(params: { from?: string; to?: string; approvedOnly?: boolean }) {
    const from = params.from?.trim();
    const to = params.to?.trim();
    if (!from || !to) {
      throw new BadRequestException(
        translate('Start date and end date are required.', 'تاريخ البداية وتاريخ النهاية مطلوبان.'),
      );
    }

    const fromDate = new Date(from);
    const toDate = new Date(to);
    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
      throw new BadRequestException(translate('Invalid date range.', 'نطاق التاريخ غير صالح.'));
    }
    if (fromDate > toDate) {
      throw new BadRequestException(
        translate('Start date must be on or before end date.', 'يجب أن يكون تاريخ البداية قبل أو يساوي تاريخ النهاية.'),
      );
    }

    const approvedOnly = params.approvedOnly === true;
    const lines = await this.loadRequisitionFollowUpLines({ from, to, approvedOnly });
    if (lines.length === 0) {
      throw new BadRequestException(
        approvedOnly
          ? translate(
              'No approved purchase requisition lines found for the selected date range.',
              'لا توجد بنود طلبات شراء معتمدة في نطاق التاريخ المحدد.',
            )
          : translate(
              'No purchase requisition lines found for the selected date range.',
              'لا توجد بنود طلبات شراء في نطاق التاريخ المحدد.',
            ),
      );
    }

    const buffer = await buildRequisitionFollowUpWorkbook(
      lines.map((line) => ({
        requisitionId: line.requisitionId,
        requisitionCode: line.requisitionCode,
        forStock: line.forStock,
        productionSubDepartment: line.productionSubDepartment,
        requisitionNotes: line.requisitionNotes,
        materialCode: line.materialCode,
        materialTitle: line.materialTitle,
        unitOfMeasurementSelected: line.unitOfMeasurementSelected,
        quantityRequested: line.quantityRequested,
        quantityReceived: line.quantityReceived,
        lastPurchasePrice: line.lastPurchasePrice,
        requestedValue: line.requestedValue,
      })),
      { from, to },
    );

    const downloadName = buildRequisitionFollowUpExcelFilename({ from, to, approvedOnly });
    // Node rejects non-ASCII in bare header values; keep ASCII in `filename=` and put the
    // localized name in RFC 5987 `filename*`.
    const asciiFallback = approvedOnly
      ? `approved-requisition-follow-up_${from}_to_${to}.xlsx`
      : `requisition-follow-up_${from}_to_${to}.xlsx`;
    return new StreamableFile(buffer, {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      disposition: `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(downloadName)}`,
      length: buffer.length,
    });
  }

  /**
   * Shared follow-up line loader for the on-screen report and Excel export.
   * When `productionSubDepartment` / `forStock` are omitted, returns lines for every requesting party in the date range.
   * `approvedOnly` defaults to false (Excel); the on-screen report passes true.
   */
  private async loadRequisitionFollowUpLines(params: {
    productionSubDepartment?: ProductionSubDepartment;
    forStock?: boolean;
    from?: string;
    to?: string;
    approvedOnly?: boolean;
  }) {
    const dateRange = this.buildDateRange(params.from, params.to);
    const conditions: SQL[] = [eq(materialPurchaseRequisitions.isPreGoLive, false)];
    if (params.approvedOnly) {
      conditions.push(
        eq(materialPurchaseRequisitions.planningDecision, APPROVAL_DECISIONS.APPROVED),
        eq(materialPurchaseRequisitions.inventoryControlDecision, APPROVAL_DECISIONS.APPROVED),
        eq(materialPurchaseRequisitions.managerDecision, APPROVAL_DECISIONS.APPROVED),
      );
    }
    if (params.forStock === true) {
      conditions.push(eq(materialPurchaseRequisitions.forStock, true));
    } else if (params.productionSubDepartment) {
      conditions.push(
        eq(materialPurchaseRequisitions.forStock, false),
        eq(materialPurchaseRequisitions.productionSubDepartment, params.productionSubDepartment),
      );
    }
    if (dateRange.from) conditions.push(gte(materialPurchaseRequisitions.createdAt, dateRange.from));
    if (dateRange.to) conditions.push(lte(materialPurchaseRequisitions.createdAt, dateRange.to));

    const rows = await this.db
      .select({
        requisitionItemId: materialPurchaseRequisitionItems.id,
        requisitionId: materialPurchaseRequisitions.id,
        requisitionCode: materialPurchaseRequisitions.code,
        forStock: materialPurchaseRequisitions.forStock,
        productionSubDepartment: materialPurchaseRequisitions.productionSubDepartment,
        requisitionNotes: materialPurchaseRequisitions.notes,
        itemNotes: materialPurchaseRequisitionItems.notes,
        materialCode: materialPurchaseRequisitionItems.materialCode,
        materialTitle: materials.title,
        unitOfMeasurement: materials.unitOfMeasurement,
        unitOfMeasurementSelected: materialPurchaseRequisitionItems.unitOfMeasurementSelected,
        quantityRequested: materialPurchaseRequisitionItems.quantityRequested,
        createdAt: materialPurchaseRequisitions.createdAt,
      })
      .from(materialPurchaseRequisitionItems)
      .innerJoin(
        materialPurchaseRequisitions,
        eq(materialPurchaseRequisitionItems.materialPurchaseRequisitionId, materialPurchaseRequisitions.id),
      )
      .innerJoin(materials, eq(materialPurchaseRequisitionItems.materialCode, materials.code))
      .where(and(...conditions))
      .orderBy(
        desc(materialPurchaseRequisitions.createdAt),
        asc(materialPurchaseRequisitions.code),
        asc(materialPurchaseRequisitionItems.materialCode),
      );

    if (rows.length === 0) return [];

    const requisitionItemIds = rows.map((row) => row.requisitionItemId);
    const materialCodes = [...new Set(rows.map((row) => row.materialCode))];

    const [conversionRows, lastPurchaseByCode, allocationRows] = await Promise.all([
      this.db
        .select({
          materialCode: materialUnitConversions.materialCode,
          unit: materialUnitConversions.unit,
          conversionFactorToBase: materialUnitConversions.conversionFactorToBase,
        })
        .from(materialUnitConversions)
        .where(inArray(materialUnitConversions.materialCode, materialCodes)),
      this.getLastPurchasePriceByMaterialCode(materialCodes),
      this.db
        .select({
          requisitionItemId: materialPurchaseOrderItemRequisitionItems.materialPurchaseRequisitionItemId,
          orderItemId: materialPurchaseOrderItemRequisitionItems.materialPurchaseOrderItemId,
          quantityAllocated: materialPurchaseOrderItemRequisitionItems.quantityAllocated,
          orderItemUnit: materialPurchaseOrderItems.unitOfMeasurementSelected,
          orderItemMaterialCode: materialPurchaseOrderItems.materialCode,
        })
        .from(materialPurchaseOrderItemRequisitionItems)
        .innerJoin(
          materialPurchaseOrderItems,
          eq(materialPurchaseOrderItemRequisitionItems.materialPurchaseOrderItemId, materialPurchaseOrderItems.id),
        )
        .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
        .where(
          and(
            inArray(materialPurchaseOrderItemRequisitionItems.materialPurchaseRequisitionItemId, requisitionItemIds),
            isNull(materialPurchaseOrders.cancelledAt),
          ),
        ),
    ]);

    const conversionsByCode = new Map<string, { unit: MaterialUnit; conversionFactorToBase: number }[]>();
    for (const row of conversionRows) {
      const list = conversionsByCode.get(row.materialCode) ?? [];
      list.push({ unit: row.unit as MaterialUnit, conversionFactorToBase: Number(row.conversionFactorToBase) });
      conversionsByCode.set(row.materialCode, list);
    }

    const orderedQtyByRequisitionItemId = new Map<string, number>();
    const allocationsByOrderItemId = new Map<
      string,
      { requisitionItemId: string; quantityAllocated: number; materialCode: string; orderItemUnit: MaterialUnit }[]
    >();

    for (const row of allocationRows) {
      const qty = Number(row.quantityAllocated);
      orderedQtyByRequisitionItemId.set(
        row.requisitionItemId,
        (orderedQtyByRequisitionItemId.get(row.requisitionItemId) ?? 0) + qty,
      );

      const list = allocationsByOrderItemId.get(row.orderItemId) ?? [];
      list.push({
        requisitionItemId: row.requisitionItemId,
        quantityAllocated: qty,
        materialCode: row.orderItemMaterialCode,
        orderItemUnit: row.orderItemUnit as MaterialUnit,
      });
      allocationsByOrderItemId.set(row.orderItemId, list);
    }

    const orderItemIds = [...allocationsByOrderItemId.keys()];
    const acceptedBaseByOrderItemId = new Map<string, number>();

    if (orderItemIds.length > 0) {
      const receiptRows = await this.db
        .select({
          orderItemId: materialPurchaseReceiptItems.materialPurchaseOrderItemId,
          unitOfMeasurementSelected: materialPurchaseReceiptItems.unitOfMeasurementSelected,
          quantityReceived: materialPurchaseReceiptItems.quantityReceived,
          materialCode: materialPurchaseOrderItems.materialCode,
        })
        .from(materialPurchaseReceiptItems)
        .innerJoin(
          materialPurchaseOrderItems,
          eq(materialPurchaseReceiptItems.materialPurchaseOrderItemId, materialPurchaseOrderItems.id),
        )
        .where(inArray(materialPurchaseReceiptItems.materialPurchaseOrderItemId, orderItemIds));

      const baseUnitByCode = new Map(rows.map((row) => [row.materialCode, row.unitOfMeasurement as MaterialUnit]));

      for (const receipt of receiptRows) {
        const baseUnit = baseUnitByCode.get(receipt.materialCode);
        if (!baseUnit) continue;
        const conversions = conversionsByCode.get(receipt.materialCode) ?? [];
        const factor = resolveConversionFactor(
          receipt.unitOfMeasurementSelected as MaterialUnit,
          baseUnit,
          conversions,
        );
        const acceptedBase = toBaseQuantity(Number(receipt.quantityReceived), factor);
        acceptedBaseByOrderItemId.set(
          receipt.orderItemId,
          (acceptedBaseByOrderItemId.get(receipt.orderItemId) ?? 0) + acceptedBase,
        );
      }
    }

    const receivedBaseByRequisitionItemId = new Map<string, number>();
    const baseUnitByCode = new Map(rows.map((row) => [row.materialCode, row.unitOfMeasurement as MaterialUnit]));
    const rowByRequisitionItemId = new Map(rows.map((row) => [row.requisitionItemId, row]));

    for (const [orderItemId, allocations] of allocationsByOrderItemId) {
      const acceptedBase = acceptedBaseByOrderItemId.get(orderItemId) ?? 0;
      if (acceptedBase <= 0) continue;

      let totalAllocatedBase = 0;
      const allocatedBases: { requisitionItemId: string; allocatedBase: number }[] = [];

      for (const allocation of allocations) {
        const baseUnit = baseUnitByCode.get(allocation.materialCode);
        if (!baseUnit) continue;
        const reqRow = rowByRequisitionItemId.get(allocation.requisitionItemId);
        if (!reqRow) continue;
        const conversions = conversionsByCode.get(allocation.materialCode) ?? [];
        const reqFactor = resolveConversionFactor(
          reqRow.unitOfMeasurementSelected as MaterialUnit,
          baseUnit,
          conversions,
        );
        const allocatedBase = toBaseQuantity(allocation.quantityAllocated, reqFactor);
        totalAllocatedBase += allocatedBase;
        allocatedBases.push({ requisitionItemId: allocation.requisitionItemId, allocatedBase });
      }

      if (totalAllocatedBase <= 0) continue;

      for (const { requisitionItemId, allocatedBase } of allocatedBases) {
        const share = allocatedBase / totalAllocatedBase;
        receivedBaseByRequisitionItemId.set(
          requisitionItemId,
          (receivedBaseByRequisitionItemId.get(requisitionItemId) ?? 0) + share * acceptedBase,
        );
      }
    }

    return rows.map((row) => {
      const baseUnit = row.unitOfMeasurement as MaterialUnit;
      const lineUnit = row.unitOfMeasurementSelected as MaterialUnit;
      const conversions = conversionsByCode.get(row.materialCode) ?? [];
      const lineFactor = resolveConversionFactor(lineUnit, baseUnit, conversions);
      const quantityRequested = Number(row.quantityRequested);
      const quantityOrdered = orderedQtyByRequisitionItemId.get(row.requisitionItemId) ?? 0;
      const receivedBase = receivedBaseByRequisitionItemId.get(row.requisitionItemId) ?? 0;
      const quantityReceivedRaw = lineFactor === 0 ? receivedBase : receivedBase / lineFactor;
      const quantityReceived = Math.min(quantityRequested, Math.max(0, quantityReceivedRaw));

      const lastPurchase = lastPurchaseByCode.get(row.materialCode);
      const lastPurchasePrice =
        lastPurchase != null
          ? convertUnitPrice(lastPurchase.unitPrice, lastPurchase.purchaseUnit, lineUnit, baseUnit, conversions)
          : null;

      return {
        requisitionItemId: row.requisitionItemId,
        requisitionId: row.requisitionId,
        requisitionCode: row.requisitionCode,
        forStock: row.forStock,
        productionSubDepartment: row.productionSubDepartment as ProductionSubDepartment | null,
        requisitionNotes: row.requisitionNotes,
        itemNotes: row.itemNotes,
        materialCode: row.materialCode,
        materialTitle: row.materialTitle,
        unitOfMeasurementSelected: lineUnit,
        quantityRequested,
        quantityOrdered,
        quantityReceived,
        lastPurchasePrice,
        requestedValue: lastPurchasePrice != null ? quantityRequested * lastPurchasePrice : null,
        orderedValue: lastPurchasePrice != null ? quantityOrdered * lastPurchasePrice : null,
        receivedValue: lastPurchasePrice != null ? quantityReceived * lastPurchasePrice : null,
        createdAt: row.createdAt,
      };
    });
  }

  public async getRequisitionHistory(params: { materialCode: string; from?: string; to?: string }) {
    const [material] = await this.db
      .select({ code: materials.code, title: materials.title, unitOfMeasurement: materials.unitOfMeasurement })
      .from(materials)
      .where(eq(materials.code, params.materialCode))
      .limit(1);

    if (!material) {
      throw new NotFoundException(
        translate(
          `Material with code ${params.materialCode} does not exist.`,
          `لا توجد مادة بالرمز ${params.materialCode}.`,
        ),
      );
    }

    const dateRange = this.buildDateRange(params.from, params.to);
    const conditions: SQL[] = [eq(materialPurchaseRequisitionItems.materialCode, params.materialCode)];
    if (dateRange.from) conditions.push(gte(materialPurchaseRequisitions.createdAt, dateRange.from));
    if (dateRange.to) conditions.push(lte(materialPurchaseRequisitions.createdAt, dateRange.to));

    const requester = alias(users, 'mprq_requester');
    const manager = alias(users, 'mprq_manager');

    const rows = await this.db
      .select({
        requisitionItemId: materialPurchaseRequisitionItems.id,
        requisitionId: materialPurchaseRequisitions.id,
        requisitionCode: materialPurchaseRequisitions.code,
        createdAt: materialPurchaseRequisitions.createdAt,
        forStock: materialPurchaseRequisitions.forStock,
        productionSubDepartment: materialPurchaseRequisitions.productionSubDepartment,
        managerId: materialPurchaseRequisitions.productionSubDepartmentManagerId,
        managerName: manager.name,
        createdById: materialPurchaseRequisitions.createdBy,
        createdByName: requester.name,
        unitOfMeasurementSelected: materialPurchaseRequisitionItems.unitOfMeasurementSelected,
        quantityRequested: materialPurchaseRequisitionItems.quantityRequested,
        notes: materialPurchaseRequisitionItems.notes,
        isPreGoLive: materialPurchaseRequisitions.isPreGoLive,
        planningDecision: materialPurchaseRequisitions.planningDecision,
        inventoryControlDecision: materialPurchaseRequisitions.inventoryControlDecision,
        managerDecision: materialPurchaseRequisitions.managerDecision,
      })
      .from(materialPurchaseRequisitionItems)
      .innerJoin(
        materialPurchaseRequisitions,
        eq(materialPurchaseRequisitionItems.materialPurchaseRequisitionId, materialPurchaseRequisitions.id),
      )
      .innerJoin(requester, eq(materialPurchaseRequisitions.createdBy, requester.id))
      .leftJoin(manager, eq(materialPurchaseRequisitions.productionSubDepartmentManagerId, manager.id))
      .where(and(...conditions))
      .orderBy(asc(materialPurchaseRequisitions.createdAt));

    const [materialWithConversions] = await this.attachUnitConversions([{ ...material, materialCode: material.code }]);
    const conversions = materialWithConversions.unitConversions.map((row) => ({
      unit: row.unit as MaterialUnit,
      conversionFactorToBase: row.conversionFactorToBase,
    }));
    const baseUnit = material.unitOfMeasurement as MaterialUnit;

    let totalQuantity = 0;
    let approvedQuantity = 0;
    let pendingQuantity = 0;
    let rejectedQuantity = 0;
    let preGoLiveQuantity = 0;
    let missingConversionCount = 0;

    const entries = rows.map((row) => {
      const lineUnit = row.unitOfMeasurementSelected as MaterialUnit;
      const quantityRequested = Number(row.quantityRequested);
      const canConvert = this.canConvertEnteredUnitToBase(lineUnit, baseUnit, conversions);
      const quantityRequestedInBase = canConvert
        ? toBaseQuantity(quantityRequested, resolveConversionFactor(lineUnit, baseUnit, conversions))
        : null;
      const status = this.deriveRequisitionStatus({
        planningDecision: row.planningDecision as ApprovalDecision,
        inventoryControlDecision: row.inventoryControlDecision as ApprovalDecision,
        managerDecision: row.managerDecision as ApprovalDecision,
      });

      if (quantityRequestedInBase == null) {
        missingConversionCount += 1;
      } else {
        totalQuantity += quantityRequestedInBase;
        if (row.isPreGoLive) {
          preGoLiveQuantity += quantityRequestedInBase;
        } else if (status === 'approved') {
          approvedQuantity += quantityRequestedInBase;
        } else if (status === 'rejected') {
          rejectedQuantity += quantityRequestedInBase;
        } else {
          pendingQuantity += quantityRequestedInBase;
        }
      }

      return {
        requisitionItemId: row.requisitionItemId,
        requisitionId: row.requisitionId,
        requisitionCode: row.requisitionCode,
        createdAt: row.createdAt,
        forStock: row.forStock,
        productionSubDepartment: row.productionSubDepartment,
        managerId: row.managerId,
        managerName: row.managerName,
        createdById: row.createdById,
        createdByName: row.createdByName,
        unitOfMeasurementSelected: lineUnit,
        quantityRequested,
        quantityRequestedInBase,
        status,
        isPreGoLive: row.isPreGoLive,
        notes: row.notes,
      };
    });

    return {
      material: {
        code: materialWithConversions.code,
        title: materialWithConversions.title,
        unitOfMeasurement: materialWithConversions.unitOfMeasurement,
        unitConversions: materialWithConversions.unitConversions,
      },
      entries,
      summary: {
        requisitionCount: entries.length,
        totalQuantity,
        approvedQuantity,
        pendingQuantity,
        rejectedQuantity,
        preGoLiveQuantity,
        missingConversionCount,
      },
    };
  }

  // ============================== PRIVATE METHODS ==============================

  private deriveRequisitionStatus(gates: {
    planningDecision: ApprovalDecision;
    inventoryControlDecision: ApprovalDecision;
    managerDecision: ApprovalDecision;
  }): 'rejected' | 'approved' | 'pending' {
    if (
      gates.planningDecision === APPROVAL_DECISIONS.REJECTED ||
      gates.inventoryControlDecision === APPROVAL_DECISIONS.REJECTED ||
      gates.managerDecision === APPROVAL_DECISIONS.REJECTED
    ) {
      return 'rejected';
    }
    if (
      gates.planningDecision === APPROVAL_DECISIONS.APPROVED &&
      gates.inventoryControlDecision === APPROVAL_DECISIONS.APPROVED &&
      gates.managerDecision === APPROVAL_DECISIONS.APPROVED
    ) {
      return 'approved';
    }
    return 'pending';
  }

  private canConvertEnteredUnitToBase(
    selectedUnit: MaterialUnit,
    baseUnit: MaterialUnit,
    unitConversions: { unit: MaterialUnit; conversionFactorToBase: number }[],
  ): boolean {
    if (selectedUnit === baseUnit) return true;
    if (unitConversions.some((row) => row.unit === selectedUnit)) return true;
    return getKnownConversionFactorToBase(selectedUnit, baseUnit, unitConversions) != null;
  }


  private async getLastPurchasePriceByMaterialCode(materialCodes: string[]) {
    const uniqueCodes = [...new Set(materialCodes)];
    if (uniqueCodes.length === 0) {
      return new Map<string, { unitPrice: number; purchaseUnit: MaterialUnit }>();
    }

    const purchaseRows = await this.db
      .selectDistinctOn([materialPurchaseOrderItems.materialCode], {
        materialCode: materialPurchaseOrderItems.materialCode,
        unitPrice: materialPurchaseOrderItems.unitPrice,
        unitOfMeasurementSelected: materialPurchaseOrderItems.unitOfMeasurementSelected,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .where(and(inArray(materialPurchaseOrderItems.materialCode, uniqueCodes), isNull(materialPurchaseOrders.cancelledAt)))
      .orderBy(materialPurchaseOrderItems.materialCode, desc(materialPurchaseOrders.createdAt));

    return new Map(
      purchaseRows.map((row) => [
        row.materialCode,
        {
          unitPrice: Number(row.unitPrice),
          purchaseUnit: row.unitOfMeasurementSelected as MaterialUnit,
        },
      ]),
    );
  }

  private parseGroupBy(value?: string): GroupBy {
    if (value && (VALID_GROUP_BY as readonly string[]).includes(value)) return value as GroupBy;
    return 'month';
  }

  private parsePriceOutlierThreshold(value?: string): number {
    if (value == null || value === '') return PRICE_OUTLIER_DEFAULT_THRESHOLD;
    const n = Number(value);
    if (!Number.isFinite(n) || n < PRICE_OUTLIER_MIN_THRESHOLD) {
      throw new BadRequestException(
        translate(
          `Threshold must be a number of at least ${PRICE_OUTLIER_MIN_THRESHOLD}.`,
          `يجب أن يكون حد الحساسية رقما لا يقل عن ${PRICE_OUTLIER_MIN_THRESHOLD}.`,
        ),
      );
    }
    return n;
  }

  private buildDateRange(from?: string, to?: string): { from?: Date; to?: Date } {
    return {
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
    };
  }

  private notCancelledWithDateRange(dateRange: { from?: Date; to?: Date }): SQL {
    const conditions: SQL[] = [isNull(materialPurchaseOrders.cancelledAt)];
    if (dateRange.from) conditions.push(gte(materialPurchaseOrders.createdAt, dateRange.from));
    if (dateRange.to) conditions.push(lte(materialPurchaseOrders.createdAt, dateRange.to));
    return and(...conditions)!;
  }

  private allOrdersWithDateRange(dateRange: { from?: Date; to?: Date }): SQL | undefined {
    const conditions: SQL[] = [];
    if (dateRange.from) conditions.push(gte(materialPurchaseOrders.createdAt, dateRange.from));
    if (dateRange.to) conditions.push(lte(materialPurchaseOrders.createdAt, dateRange.to));
    return conditions.length > 0 ? and(...conditions) : undefined;
  }

  private async getOverview(dateRange: { from?: Date; to?: Date }) {
    const allWhere = this.allOrdersWithDateRange(dateRange);

    const [row] = await this.db
      .select({
        totalSpend: sql<number>`coalesce(sum(case when ${materialPurchaseOrders.cancelledAt} is null then ${invoiceTotalPurchases} else 0 end), 0)`,
        totalOrders: sql<number>`count(*) filter (where ${materialPurchaseOrders.cancelledAt} is null)`,
        completedCount: sql<number>`count(*) filter (where ${materialPurchaseOrders.completedAt} is not null and ${materialPurchaseOrders.cancelledAt} is null)`,
        completedAmount: sql<number>`coalesce(sum(case when ${materialPurchaseOrders.completedAt} is not null and ${materialPurchaseOrders.cancelledAt} is null then ${invoiceTotalPurchases} else 0 end), 0)`,
        openCount: sql<number>`count(*) filter (where ${materialPurchaseOrders.completedAt} is null and ${materialPurchaseOrders.cancelledAt} is null)`,
        openAmount: sql<number>`coalesce(sum(case when ${materialPurchaseOrders.completedAt} is null and ${materialPurchaseOrders.cancelledAt} is null then ${invoiceTotalPurchases} else 0 end), 0)`,
        cancelledCount: sql<number>`count(*) filter (where ${materialPurchaseOrders.cancelledAt} is not null)`,
        cancelledAmount: sql<number>`coalesce(sum(case when ${materialPurchaseOrders.cancelledAt} is not null then ${invoiceTotalPurchases} else 0 end), 0)`,
      })
      .from(materialPurchaseOrders)
      .where(allWhere);

    const totalSpend = Number(row?.totalSpend ?? 0);
    const totalOrders = Number(row?.totalOrders ?? 0);

    return {
      totalSpend,
      totalOrders,
      avgOrderValue: totalOrders > 0 ? totalSpend / totalOrders : 0,
      completedCount: Number(row?.completedCount ?? 0),
      completedAmount: Number(row?.completedAmount ?? 0),
      openCount: Number(row?.openCount ?? 0),
      openAmount: Number(row?.openAmount ?? 0),
      cancelledCount: Number(row?.cancelledCount ?? 0),
      cancelledAmount: Number(row?.cancelledAmount ?? 0),
    };
  }

  private async getByPeriod(dateRange: { from?: Date; to?: Date }, groupBy: GroupBy) {
    const where = this.notCancelledWithDateRange(dateRange);
    const bucket = sql<string>`date_trunc('${sql.raw(groupBy)}', ${materialPurchaseOrders.createdAt})`;

    const rows = await this.db
      .select({
        period: bucket.as('period'),
        totalSpend: sql<number>`coalesce(sum(${invoiceTotalPurchases}), 0)`,
        orderCount: count(),
      })
      .from(materialPurchaseOrders)
      .where(where)
      .groupBy(sql`period`)
      .orderBy(sql`period`);

    return rows.map((r) => ({
      period: r.period,
      totalSpend: Number(r.totalSpend),
      orderCount: Number(r.orderCount),
      avgOrderValue: Number(r.orderCount) > 0 ? Number(r.totalSpend) / Number(r.orderCount) : 0,
    }));
  }

  private async getBySupplier(dateRange: { from?: Date; to?: Date }) {
    const where = this.notCancelledWithDateRange(dateRange);

    const rows = await this.db
      .select({
        supplierId: suppliers.id,
        supplierCode: suppliers.code,
        supplierName: suppliers.name,
        totalSpend: sql<number>`coalesce(sum(${invoiceTotalPurchases}), 0)`,
        orderCount: count(),
      })
      .from(materialPurchaseOrders)
      .innerJoin(suppliers, eq(materialPurchaseOrders.supplierId, suppliers.id))
      .where(where)
      .groupBy(suppliers.id, suppliers.code, suppliers.name)
      .orderBy(desc(sql`coalesce(sum(${invoiceTotalPurchases}), 0)`));

    return rows.map((r) => ({
      supplierId: r.supplierId,
      supplierCode: r.supplierCode,
      supplierName: r.supplierName,
      totalSpend: Number(r.totalSpend),
      orderCount: Number(r.orderCount),
      avgOrderValue: Number(r.orderCount) > 0 ? Number(r.totalSpend) / Number(r.orderCount) : 0,
    }));
  }

  private async getByMaterial(dateRange: { from?: Date; to?: Date }, limit: number) {
    const where = this.notCancelledWithDateRange(dateRange);

    const rows = await this.db
      .select({
        materialCode: materialPurchaseOrderItems.materialCode,
        materialTitle: materials.title,
        unitOfMeasurement: materials.unitOfMeasurement,
        totalSpend: sql<number>`coalesce(sum(${allocatedInvoiceSpend}), 0)`,
        totalQuantity: sql<number>`coalesce(sum(${quantityOrderedInBase}), 0)`,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(materials, eq(materialPurchaseOrderItems.materialCode, materials.code))
      .where(where)
      .groupBy(materialPurchaseOrderItems.materialCode, materials.title, materials.unitOfMeasurement)
      .orderBy(desc(sql`coalesce(sum(${allocatedInvoiceSpend}), 0)`))
      .limit(limit);

    const mapped = rows.map((r) => ({
      materialCode: r.materialCode,
      materialTitle: r.materialTitle,
      unitOfMeasurement: r.unitOfMeasurement,
      totalSpend: Number(r.totalSpend),
      totalQuantity: Number(r.totalQuantity),
      avgUnitPrice: Number(r.totalQuantity) > 0 ? Number(r.totalSpend) / Number(r.totalQuantity) : 0,
    }));

    return this.attachUnitConversions(mapped);
  }

  private async getByMainCategory(dateRange: { from?: Date; to?: Date }) {
    const where = this.notCancelledWithDateRange(dateRange);

    const rows = await this.db
      .select({
        mainCategoryId: materialCategoryMains.id,
        mainCategoryTitle: materialCategoryMains.title,
        materialCount: sql<number>`count(distinct ${materialPurchaseOrderItems.materialCode})`,
        totalQuantity: sql<number>`coalesce(sum(${quantityOrderedInBase}), 0)`,
        totalSpend: sql<number>`coalesce(sum(${allocatedInvoiceSpend}), 0)`,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(materials, eq(materialPurchaseOrderItems.materialCode, materials.code))
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .innerJoin(materialCategoryMains, eq(materialCategorySubs.mainCategoryId, materialCategoryMains.id))
      .where(where)
      .groupBy(materialCategoryMains.id, materialCategoryMains.title)
      .orderBy(desc(sql`coalesce(sum(${allocatedInvoiceSpend}), 0)`));

    return rows.map((r) => ({
      mainCategoryId: r.mainCategoryId,
      mainCategoryTitle: r.mainCategoryTitle,
      materialCount: Number(r.materialCount),
      totalQuantity: Number(r.totalQuantity),
      totalSpend: Number(r.totalSpend),
    }));
  }

  private async getTopOrders(dateRange: { from?: Date; to?: Date }, limit: number) {
    const where = this.notCancelledWithDateRange(dateRange);

    const rows = await this.db
      .select({
        orderId: materialPurchaseOrders.id,
        orderCode: materialPurchaseOrders.code,
        invoiceNumbers: orderInvoiceNumbers,
        supplierId: suppliers.id,
        supplierName: suppliers.name,
        invoiceTotalPurchases: invoiceTotalPurchases,
        createdAt: materialPurchaseOrders.createdAt,
        completedAt: materialPurchaseOrders.completedAt,
      })
      .from(materialPurchaseOrders)
      .innerJoin(suppliers, eq(materialPurchaseOrders.supplierId, suppliers.id))
      .where(where)
      .orderBy(desc(invoiceTotalPurchases))
      .limit(limit);

    return rows.map((r) => ({
      orderId: r.orderId,
      orderCode: r.orderCode,
      invoiceNumbers: (r.invoiceNumbers ?? []).filter((n): n is string => n != null),
      supplierId: r.supplierId,
      supplierName: r.supplierName,
      invoiceTotalPurchases: Number(r.invoiceTotalPurchases),
      createdAt: r.createdAt,
      completedAt: r.completedAt,
    }));
  }

  private async getCategoryOverview(where: SQL) {
    const [row] = await this.db
      .select({
        totalSpend: sql<number>`coalesce(sum(${allocatedInvoiceSpend}), 0)`,
        totalOrders: sql<number>`count(distinct ${materialPurchaseOrders.id})`,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(materials, eq(materialPurchaseOrderItems.materialCode, materials.code))
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .where(where);

    const totalSpend = Number(row?.totalSpend ?? 0);
    const totalOrders = Number(row?.totalOrders ?? 0);

    return {
      totalSpend,
      totalOrders,
      avgOrderValue: totalOrders > 0 ? totalSpend / totalOrders : 0,
    };
  }

  private async getCategoryBySubCategory(where: SQL) {
    const rows = await this.db
      .select({
        subCategoryId: materialCategorySubs.id,
        subCategoryTitle: materialCategorySubs.title,
        materialCount: sql<number>`count(distinct ${materialPurchaseOrderItems.materialCode})`,
        totalQuantity: sql<number>`coalesce(sum(${quantityOrderedInBase}), 0)`,
        totalSpend: sql<number>`coalesce(sum(${allocatedInvoiceSpend}), 0)`,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(materials, eq(materialPurchaseOrderItems.materialCode, materials.code))
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .where(where)
      .groupBy(materialCategorySubs.id, materialCategorySubs.title)
      .orderBy(desc(sql`coalesce(sum(${allocatedInvoiceSpend}), 0)`));

    return rows.map((r) => ({
      subCategoryId: r.subCategoryId,
      subCategoryTitle: r.subCategoryTitle,
      materialCount: Number(r.materialCount),
      totalQuantity: Number(r.totalQuantity),
      totalSpend: Number(r.totalSpend),
    }));
  }

  private async getCategoryBySupplier(where: SQL) {
    const rows = await this.db
      .select({
        supplierId: suppliers.id,
        supplierCode: suppliers.code,
        supplierName: suppliers.name,
        totalSpend: sql<number>`coalesce(sum(${allocatedInvoiceSpend}), 0)`,
        orderCount: sql<number>`count(distinct ${materialPurchaseOrders.id})`,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(suppliers, eq(materialPurchaseOrders.supplierId, suppliers.id))
      .innerJoin(materials, eq(materialPurchaseOrderItems.materialCode, materials.code))
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .where(where)
      .groupBy(suppliers.id, suppliers.code, suppliers.name)
      .orderBy(desc(sql`coalesce(sum(${allocatedInvoiceSpend}), 0)`));

    return rows.map((r) => ({
      supplierId: r.supplierId,
      supplierCode: r.supplierCode,
      supplierName: r.supplierName,
      totalSpend: Number(r.totalSpend),
      orderCount: Number(r.orderCount),
      avgOrderValue: Number(r.orderCount) > 0 ? Number(r.totalSpend) / Number(r.orderCount) : 0,
    }));
  }

  private async getCategoryOrders(where: SQL) {
    const rows = await this.db
      .select({
        orderId: materialPurchaseOrders.id,
        orderCode: materialPurchaseOrders.code,
        invoiceNumbers: orderInvoiceNumbers,
        invoiceIssuedAt: orderLatestInvoiceIssuedAt,
        supplierId: suppliers.id,
        supplierName: suppliers.name,
        invoiceTotalPurchases: invoiceTotalPurchases,
        createdAt: materialPurchaseOrders.createdAt,
        completedAt: materialPurchaseOrders.completedAt,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(suppliers, eq(materialPurchaseOrders.supplierId, suppliers.id))
      .innerJoin(materials, eq(materialPurchaseOrderItems.materialCode, materials.code))
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .where(where)
      .groupBy(
        materialPurchaseOrders.id,
        materialPurchaseOrders.code,
        suppliers.id,
        suppliers.name,
        materialPurchaseOrders.createdAt,
        materialPurchaseOrders.completedAt,
      )
      .orderBy(desc(orderLatestInvoiceIssuedAt), desc(materialPurchaseOrders.createdAt));

    const orderIds = rows.map((r) => r.orderId);
    const legacyByOrderId = await this.getInventoryTransactionLegacyNumbersByOrderIds(orderIds);

    return rows.map((r) => ({
      orderId: r.orderId,
      orderCode: r.orderCode,
      invoiceNumbers: (r.invoiceNumbers ?? []).filter((n): n is string => n != null),
      invoiceIssuedAt: r.invoiceIssuedAt,
      supplierId: r.supplierId,
      supplierName: r.supplierName,
      invoiceTotalPurchases: Number(r.invoiceTotalPurchases),
      createdAt: r.createdAt,
      completedAt: r.completedAt,
      inventoryTransactionLegacyNumbers: legacyByOrderId.get(r.orderId) ?? [],
    }));
  }

  private async getInventoryTransactionLegacyNumbersByOrderIds(orderIds: string[]) {
    const legacyByOrderId = new Map<string, string[]>();
    if (orderIds.length === 0) return legacyByOrderId;

    const rows = await this.db
      .select({
        orderId: materialPurchaseReceipts.materialPurchaseOrderId,
        legacyNumber: inventoryTransactions.legacyNumber,
      })
      .from(materialPurchaseReceipts)
      .innerJoin(inventoryTransactions, eq(inventoryTransactions.materialPurchaseReceiptId, materialPurchaseReceipts.id))
      .where(and(inArray(materialPurchaseReceipts.materialPurchaseOrderId, orderIds), isNotNull(inventoryTransactions.legacyNumber)));

    for (const row of rows) {
      if (!row.legacyNumber) continue;
      const existing = legacyByOrderId.get(row.orderId) ?? [];
      if (!existing.includes(row.legacyNumber)) existing.push(row.legacyNumber);
      legacyByOrderId.set(row.orderId, existing);
    }

    return legacyByOrderId;
  }

  private async getInventoryTransactionLegacyNumbersByOrderItemIds(itemIds: string[]) {
    const legacyByItemId = new Map<string, string[]>();
    if (itemIds.length === 0) return legacyByItemId;

    const rows = await this.db
      .select({
        itemId: materialPurchaseReceiptItems.materialPurchaseOrderItemId,
        legacyNumber: inventoryTransactions.legacyNumber,
      })
      .from(materialPurchaseReceiptItems)
      .innerJoin(
        materialPurchaseReceipts,
        eq(materialPurchaseReceiptItems.materialPurchaseReceiptId, materialPurchaseReceipts.id),
      )
      .innerJoin(inventoryTransactions, eq(inventoryTransactions.materialPurchaseReceiptId, materialPurchaseReceipts.id))
      .where(
        and(
          inArray(materialPurchaseReceiptItems.materialPurchaseOrderItemId, itemIds),
          isNotNull(inventoryTransactions.legacyNumber),
        ),
      );

    for (const row of rows) {
      if (!row.legacyNumber) continue;
      const existing = legacyByItemId.get(row.itemId) ?? [];
      if (!existing.includes(row.legacyNumber)) existing.push(row.legacyNumber);
      legacyByItemId.set(row.itemId, existing);
    }

    return legacyByItemId;
  }

  private async getCategoryTopMaterials(where: SQL) {
    const rows = await this.db
      .select({
        materialCode: materialPurchaseOrderItems.materialCode,
        materialTitle: materials.title,
        unitOfMeasurement: materials.unitOfMeasurement,
        totalSpend: sql<number>`coalesce(sum(${allocatedInvoiceSpend}), 0)`,
        totalQuantity: sql<number>`coalesce(sum(${quantityOrderedInBase}), 0)`,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(materials, eq(materialPurchaseOrderItems.materialCode, materials.code))
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .where(where)
      .groupBy(materialPurchaseOrderItems.materialCode, materials.title, materials.unitOfMeasurement)
      .orderBy(desc(sql`coalesce(sum(${allocatedInvoiceSpend}), 0)`));

    const mapped = rows.map((r) => ({
      materialCode: r.materialCode,
      materialTitle: r.materialTitle,
      unitOfMeasurement: r.unitOfMeasurement,
      totalSpend: Number(r.totalSpend),
      totalQuantity: Number(r.totalQuantity),
      avgUnitPrice: Number(r.totalQuantity) > 0 ? Number(r.totalSpend) / Number(r.totalQuantity) : 0,
    }));

    return this.attachUnitConversions(mapped);
  }

  private async getComparisonOverviewBySupplier(where: SQL) {
    const rows = await this.db
      .select({
        supplierId: materialPurchaseOrders.supplierId,
        totalSpend: sql<number>`coalesce(sum(${invoiceTotalPurchases}), 0)`,
        orderCount: count(),
      })
      .from(materialPurchaseOrders)
      .where(where)
      .groupBy(materialPurchaseOrders.supplierId);

    return new Map(
      rows.map((row) => [
        row.supplierId,
        {
          totalSpend: Number(row.totalSpend),
          orderCount: Number(row.orderCount),
        },
      ]),
    );
  }

  private async getComparisonMaterialsBySupplier(where: SQL) {
    return this.db
      .select({
        supplierId: materialPurchaseOrders.supplierId,
        materialCode: materialPurchaseOrderItems.materialCode,
        materialTitle: materials.title,
        unitOfMeasurement: materials.unitOfMeasurement,
        quantity: sql<number>`coalesce(sum(${quantityOrderedInBase}), 0)`,
        lineValue: sql<number>`coalesce(sum(${materialPurchaseOrderItems.quantityOrdered} * ${materialPurchaseOrderItems.unitPrice}), 0)`,
        orderCount: sql<number>`count(distinct ${materialPurchaseOrders.id})`,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(materials, eq(materialPurchaseOrderItems.materialCode, materials.code))
      .where(where)
      .groupBy(
        materialPurchaseOrders.supplierId,
        materialPurchaseOrderItems.materialCode,
        materials.title,
        materials.unitOfMeasurement,
      );
  }

  private async getLastPurchasePriceBySupplierAndMaterial(where: SQL) {
    return this.db
      .selectDistinctOn([materialPurchaseOrders.supplierId, materialPurchaseOrderItems.materialCode], {
        supplierId: materialPurchaseOrders.supplierId,
        materialCode: materialPurchaseOrderItems.materialCode,
        lastUnitPrice: unitPriceInBase,
        lastPurchasedAt: materialPurchaseOrders.createdAt,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .where(where)
      .orderBy(
        materialPurchaseOrders.supplierId,
        materialPurchaseOrderItems.materialCode,
        desc(materialPurchaseOrders.createdAt),
      );
  }

  private async getSupplierOverview(where: SQL) {
    const [row] = await this.db
      .select({
        totalSpend: sql<number>`coalesce(sum(${invoiceTotalPurchases}), 0)`,
        totalOrders: count(),
      })
      .from(materialPurchaseOrders)
      .where(where);

    const totalSpend = Number(row?.totalSpend ?? 0);
    const totalOrders = Number(row?.totalOrders ?? 0);

    return {
      totalSpend,
      totalOrders,
      avgOrderValue: totalOrders > 0 ? totalSpend / totalOrders : 0,
    };
  }

  private async getSupplierByPeriod(where: SQL, groupBy: GroupBy) {
    const bucket = sql<string>`date_trunc('${sql.raw(groupBy)}', ${materialPurchaseOrders.createdAt})`;

    const rows = await this.db
      .select({
        period: bucket.as('period'),
        totalSpend: sql<number>`coalesce(sum(${invoiceTotalPurchases}), 0)`,
        orderCount: count(),
      })
      .from(materialPurchaseOrders)
      .where(where)
      .groupBy(sql`period`)
      .orderBy(sql`period`);

    return rows.map((r) => ({
      period: r.period,
      totalSpend: Number(r.totalSpend),
      orderCount: Number(r.orderCount),
      avgOrderValue: Number(r.orderCount) > 0 ? Number(r.totalSpend) / Number(r.orderCount) : 0,
    }));
  }

  private async getSupplierByMainCategory(where: SQL) {
    const rows = await this.db
      .select({
        mainCategoryId: materialCategoryMains.id,
        mainCategoryTitle: materialCategoryMains.title,
        materialCount: sql<number>`count(distinct ${materialPurchaseOrderItems.materialCode})`,
        totalQuantity: sql<number>`coalesce(sum(${quantityOrderedInBase}), 0)`,
        totalSpend: sql<number>`coalesce(sum(${allocatedInvoiceSpend}), 0)`,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(materials, eq(materialPurchaseOrderItems.materialCode, materials.code))
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .innerJoin(materialCategoryMains, eq(materialCategorySubs.mainCategoryId, materialCategoryMains.id))
      .where(where)
      .groupBy(materialCategoryMains.id, materialCategoryMains.title)
      .orderBy(desc(sql`coalesce(sum(${allocatedInvoiceSpend}), 0)`));

    return rows.map((r) => ({
      mainCategoryId: r.mainCategoryId,
      mainCategoryTitle: r.mainCategoryTitle,
      materialCount: Number(r.materialCount),
      totalQuantity: Number(r.totalQuantity),
      totalSpend: Number(r.totalSpend),
    }));
  }

  private async getSupplierBySubCategory(where: SQL) {
    const rows = await this.db
      .select({
        mainCategoryId: materialCategoryMains.id,
        mainCategoryTitle: materialCategoryMains.title,
        subCategoryId: materialCategorySubs.id,
        subCategoryTitle: materialCategorySubs.title,
        materialCount: sql<number>`count(distinct ${materialPurchaseOrderItems.materialCode})`,
        totalQuantity: sql<number>`coalesce(sum(${quantityOrderedInBase}), 0)`,
        totalSpend: sql<number>`coalesce(sum(${allocatedInvoiceSpend}), 0)`,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(materials, eq(materialPurchaseOrderItems.materialCode, materials.code))
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .innerJoin(materialCategoryMains, eq(materialCategorySubs.mainCategoryId, materialCategoryMains.id))
      .where(where)
      .groupBy(
        materialCategoryMains.id,
        materialCategoryMains.title,
        materialCategorySubs.id,
        materialCategorySubs.title,
      )
      .orderBy(desc(sql`coalesce(sum(${allocatedInvoiceSpend}), 0)`));

    return rows.map((r) => ({
      mainCategoryId: r.mainCategoryId,
      mainCategoryTitle: r.mainCategoryTitle,
      subCategoryId: r.subCategoryId,
      subCategoryTitle: r.subCategoryTitle,
      materialCount: Number(r.materialCount),
      totalQuantity: Number(r.totalQuantity),
      totalSpend: Number(r.totalSpend),
    }));
  }

  private async getSupplierOrders(where: SQL) {
    const rows = await this.db
      .select({
        orderId: materialPurchaseOrders.id,
        orderCode: materialPurchaseOrders.code,
        invoiceNumbers: orderInvoiceNumbers,
        invoiceIssuedAt: orderLatestInvoiceIssuedAt,
        invoiceTotalPurchases: invoiceTotalPurchases,
        createdAt: materialPurchaseOrders.createdAt,
        completedAt: materialPurchaseOrders.completedAt,
      })
      .from(materialPurchaseOrders)
      .where(where)
      .orderBy(desc(orderLatestInvoiceIssuedAt), desc(materialPurchaseOrders.createdAt));

    const orderIds = rows.map((r) => r.orderId);
    const legacyByOrderId = await this.getInventoryTransactionLegacyNumbersByOrderIds(orderIds);

    return rows.map((r) => ({
      orderId: r.orderId,
      orderCode: r.orderCode,
      invoiceNumbers: (r.invoiceNumbers ?? []).filter((n): n is string => n != null),
      invoiceIssuedAt: r.invoiceIssuedAt,
      invoiceTotalPurchases: Number(r.invoiceTotalPurchases),
      createdAt: r.createdAt,
      completedAt: r.completedAt,
      inventoryTransactionLegacyNumbers: legacyByOrderId.get(r.orderId) ?? [],
    }));
  }

  private async getSupplierMaterials(where: SQL) {
    const rows = await this.db
      .select({
        materialCode: materialPurchaseOrderItems.materialCode,
        materialTitle: materials.title,
        unitOfMeasurement: materials.unitOfMeasurement,
        totalSpend: sql<number>`coalesce(sum(${allocatedInvoiceSpend}), 0)`,
        totalQuantity: sql<number>`coalesce(sum(${quantityOrderedInBase}), 0)`,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(materials, eq(materialPurchaseOrderItems.materialCode, materials.code))
      .where(where)
      .groupBy(materialPurchaseOrderItems.materialCode, materials.title, materials.unitOfMeasurement)
      .orderBy(desc(sql`coalesce(sum(${allocatedInvoiceSpend}), 0)`));

    const mapped = rows.map((r) => ({
      materialCode: r.materialCode,
      materialTitle: r.materialTitle,
      unitOfMeasurement: r.unitOfMeasurement,
      totalSpend: Number(r.totalSpend),
      totalQuantity: Number(r.totalQuantity),
      avgUnitPrice: Number(r.totalQuantity) > 0 ? Number(r.totalSpend) / Number(r.totalQuantity) : 0,
    }));

    return this.attachUnitConversions(mapped);
  }

  private async loadConversionFactorsByMaterial(materialCodes: string[]): Promise<Map<string, number[]>> {
    const codes = [...new Set(materialCodes.filter(Boolean))];
    const byCode = new Map<string, number[]>();
    if (codes.length === 0) return byCode;

    const conversions = await this.db
      .select({
        materialCode: materialUnitConversions.materialCode,
        conversionFactorToBase: materialUnitConversions.conversionFactorToBase,
      })
      .from(materialUnitConversions)
      .where(inArray(materialUnitConversions.materialCode, codes));

    for (const conversion of conversions) {
      const factor = toFinitePositiveNumber(conversion.conversionFactorToBase);
      if (factor == null || Math.abs(factor - 1) < 0.001) continue;
      const list = byCode.get(conversion.materialCode) ?? [];
      list.push(factor);
      byCode.set(conversion.materialCode, list);
    }

    return byCode;
  }

  private async attachUnitConversions<T extends { materialCode: string }>(
    rows: T[],
  ): Promise<(T & { unitConversions: MaterialUnitConversionSummary[] })[]> {
    if (rows.length === 0) return [];

    const codes = [...new Set(rows.map((row) => row.materialCode))];
    const conversions = await this.db
      .select({
        id: materialUnitConversions.id,
        materialCode: materialUnitConversions.materialCode,
        unit: materialUnitConversions.unit,
        conversionFactorToBase: materialUnitConversions.conversionFactorToBase,
      })
      .from(materialUnitConversions)
      .where(inArray(materialUnitConversions.materialCode, codes));

    const byCode = new Map<string, MaterialUnitConversionSummary[]>();
    for (const conversion of conversions) {
      const list = byCode.get(conversion.materialCode) ?? [];
      list.push({
        id: conversion.id,
        unit: conversion.unit,
        conversionFactorToBase: Number(conversion.conversionFactorToBase),
      });
      byCode.set(conversion.materialCode, list);
    }

    return rows.map((row) => ({
      ...row,
      unitConversions: byCode.get(row.materialCode) ?? [],
    }));
  }
}
