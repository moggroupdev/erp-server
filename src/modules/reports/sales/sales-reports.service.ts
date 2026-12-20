import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, count, countDistinct, desc, eq, gte, inArray, isNull, lte, sql, type SQL } from 'drizzle-orm';
import { DRIZZLE, type DrizzleDB } from 'src/database/database.constants';
import {
  contractItems,
  contracts,
  customers,
  materialCategoryMains,
  materialCategorySubs,
  materials,
  productCategoryMains,
  productCategorySubs,
  productDimensions,
  products,
} from 'src/database/schema';
import { LINE_ITEM_TYPES, MATERIAL_TYPES } from 'src/utils/constants';
import { translate } from 'src/utils/i18n/translate';
import { getSalesContractReceptionsReport } from './sales-contract-receptions';

const WAREHOUSE_MATERIAL_TYPES = [
  MATERIAL_TYPES.RAW_MATERIALS,
  MATERIAL_TYPES.MANUFACTURED_MATERIAL,
  MATERIAL_TYPES.SPARE_PARTS,
  MATERIAL_TYPES.TOOLS_AND_EQUIPMENT,
] as const;

const TOP_CUSTOMERS_LIMIT = 10;
const TOP_PRODUCTS_LIMIT = 10;
const TOP_SUPPLIED_PRODUCTS_LIMIT = 10;
const TOP_MATERIALS_LIMIT = 10;

const ORIGIN_VALUES = ['offer', 'preview', 'inquiry_only', 'legacy'] as const;
type ContractOrigin = (typeof ORIGIN_VALUES)[number];

const TOP_SORT_VALUES = ['quantity', 'amount', 'contracts'] as const;
type TopSort = (typeof TOP_SORT_VALUES)[number];

const pricedAmount = sql<number>`coalesce(sum(${contracts.totalAmount}), 0)`;
const unpricedCount = sql<number>`count(*) filter (where ${contracts.totalAmount} is null)`;
const lineAmountSum = sql<number>`coalesce(sum(${contractItems.quantity} * ${contractItems.unitPrice}), 0)`;
const lineQuantitySum = sql<number>`coalesce(sum(${contractItems.quantity}), 0)`;
const unpricedLineCount = sql<number>`count(*) filter (where ${contractItems.unitPrice} is null)`;
const contractCountExpr = countDistinct(contracts.id);
const contractOriginExpr = sql<ContractOrigin>`
  case
    when ${contracts.offerId} is not null then 'offer'
    when ${contracts.previewId} is not null then 'preview'
    when ${contracts.inquiryId} is not null then 'inquiry_only'
    else 'legacy'
  end
`;

@Injectable()
export class SalesReportsService {
  constructor(@Inject(DRIZZLE) private db: DrizzleDB) {}

  public async getContractReceptions(params: { from?: string; to?: string }) {
    const dateRange = this.buildDateRange(params.from, params.to);
    return getSalesContractReceptionsReport(this.db, this.contractsWhere(dateRange));
  }

  public async getContractsSummary(params: { from?: string; to?: string; sort?: string }) {
    const sort = this.resolveTopSort(params.sort);
    const dateRange = this.buildDateRange(params.from, params.to);
    const where = this.contractsWhere(dateRange);
    const activeLinesWhere = this.activeLinesWhere(dateRange);

    const [overview, byMonth, byOrigin, byLineKind, topCustomers, topProducts, topSuppliedProducts, topMaterials] =
      await Promise.all([
        this.getOverview(where),
        this.getByMonth(where),
        this.getByOrigin(where),
        this.getByLineKind(activeLinesWhere),
        this.getTopCustomers(where),
        this.getTopProducts(activeLinesWhere, sort),
        this.getTopSuppliedProducts(activeLinesWhere, sort),
        this.getTopMaterials(activeLinesWhere, sort),
      ]);

    return {
      overview,
      byMonth,
      byOrigin,
      byLineKind,
      topCustomers,
      topProducts,
      topSuppliedProducts,
      topMaterials,
      sort,
    };
  }

  private resolveTopSort(sort?: string): TopSort {
    if (sort === 'amount' || sort === 'contracts') return sort;
    return 'quantity';
  }

  private topRankingOrderBy(sort: TopSort, titleColumn: typeof products.title | typeof materials.title) {
    switch (sort) {
      case 'amount':
        return [desc(lineAmountSum), desc(lineQuantitySum), desc(contractCountExpr), asc(titleColumn)] as const;
      case 'contracts':
        return [desc(contractCountExpr), desc(lineQuantitySum), desc(lineAmountSum), asc(titleColumn)] as const;
      case 'quantity':
      default:
        return [desc(lineQuantitySum), desc(lineAmountSum), desc(contractCountExpr), asc(titleColumn)] as const;
    }
  }

  private buildDateRange(from?: string, to?: string): { from?: Date; to?: Date } {
    return {
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
    };
  }

  private contractsWhere(dateRange: { from?: Date; to?: Date }, customerId?: string): SQL | undefined {
    const conditions: SQL[] = [];
    if (customerId) conditions.push(eq(contracts.customerId, customerId));
    if (dateRange.from) conditions.push(gte(contracts.createdAt, dateRange.from));
    if (dateRange.to) conditions.push(lte(contracts.createdAt, dateRange.to));
    return conditions.length > 0 ? and(...conditions) : undefined;
  }

  private activeLinesWhere(dateRange: { from?: Date; to?: Date }, customerId?: string): SQL {
    const conditions: SQL[] = [isNull(contractItems.cancelledAt)];
    if (customerId) conditions.push(eq(contracts.customerId, customerId));
    if (dateRange.from) conditions.push(gte(contracts.createdAt, dateRange.from));
    if (dateRange.to) conditions.push(lte(contracts.createdAt, dateRange.to));
    return and(...conditions)!;
  }

  private async getOverview(where: SQL | undefined) {
    const cancelled = sql`${contracts.cancelledAt} is not null`;
    const completed = sql`${contracts.completedAt} is not null and ${contracts.cancelledAt} is null`;
    const notStarted = sql`${contracts.cancelledAt} is null and ${contracts.completedAt} is null and ${contracts.startedAt} is null`;
    const inProgress = sql`${contracts.cancelledAt} is null and ${contracts.completedAt} is null and ${contracts.startedAt} is not null`;

    const [row] = await this.db
      .select({
        contractCount: count(),
        totalAmount: pricedAmount,
        pricedCount: sql<number>`count(*) filter (where ${contracts.totalAmount} is not null)`,
        unpricedCount,
        notStartedCount: sql<number>`count(*) filter (where ${notStarted})`,
        notStartedAmount: sql<number>`coalesce(sum(case when ${notStarted} then ${contracts.totalAmount} else null end), 0)`,
        inProgressCount: sql<number>`count(*) filter (where ${inProgress})`,
        inProgressAmount: sql<number>`coalesce(sum(case when ${inProgress} then ${contracts.totalAmount} else null end), 0)`,
        completedCount: sql<number>`count(*) filter (where ${completed})`,
        completedAmount: sql<number>`coalesce(sum(case when ${completed} then ${contracts.totalAmount} else null end), 0)`,
        cancelledCount: sql<number>`count(*) filter (where ${cancelled})`,
        cancelledAmount: sql<number>`coalesce(sum(case when ${cancelled} then ${contracts.totalAmount} else null end), 0)`,
        legacyCount: sql<number>`count(*) filter (where ${contracts.inquiryId} is null)`,
        erpNativeCount: sql<number>`count(*) filter (where ${contracts.inquiryId} is not null)`,
        distinctCustomerCount: countDistinct(contracts.customerId),
        withDiscountCount: sql<number>`count(*) filter (where ${contracts.discountPct} is not null and ${contracts.discountPct} > 0)`,
        withNotesCount: sql<number>`count(*) filter (where ${contracts.notes} is not null and length(btrim(${contracts.notes})) > 0)`,
        factoryFulfillmentCount: sql<number>`count(*) filter (where ${contracts.deliveryAddressId} is null)`,
        deliveryAddressCount: sql<number>`count(*) filter (where ${contracts.deliveryAddressId} is not null)`,
        withDeliveryTimeCount: sql<number>`count(*) filter (where ${contracts.deliveryTime} is not null)`,
        startedCount: sql<number>`count(*) filter (where ${contracts.startedAt} is not null)`,
      })
      .from(contracts)
      .where(where);

    const [lineRow] = await this.db
      .select({
        activeLineCount: sql<number>`count(*) filter (where ${contractItems.cancelledAt} is null)`,
        cancelledLineCount: sql<number>`count(*) filter (where ${contractItems.cancelledAt} is not null)`,
        productLineCount: sql<number>`count(*) filter (where ${contractItems.cancelledAt} is null and ${contractItems.itemType} = ${LINE_ITEM_TYPES.PRODUCT})`,
        materialLineCount: sql<number>`count(*) filter (where ${contractItems.cancelledAt} is null and ${contractItems.itemType} = ${LINE_ITEM_TYPES.MATERIAL})`,
        unpricedLineCount: sql<number>`count(*) filter (where ${contractItems.cancelledAt} is null and ${contractItems.unitPrice} is null)`,
      })
      .from(contractItems)
      .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
      .where(where);

    const notStartedCount = Number(row?.notStartedCount ?? 0);
    const inProgressCount = Number(row?.inProgressCount ?? 0);
    const pricedCount = Number(row?.pricedCount ?? 0);
    const totalAmount = Number(row?.totalAmount ?? 0);

    return {
      contractCount: Number(row?.contractCount ?? 0),
      totalAmount,
      pricedCount,
      unpricedCount: Number(row?.unpricedCount ?? 0),
      avgAmount: pricedCount > 0 ? totalAmount / pricedCount : 0,
      openCount: notStartedCount + inProgressCount,
      notStartedCount,
      notStartedAmount: Number(row?.notStartedAmount ?? 0),
      inProgressCount,
      inProgressAmount: Number(row?.inProgressAmount ?? 0),
      completedCount: Number(row?.completedCount ?? 0),
      completedAmount: Number(row?.completedAmount ?? 0),
      cancelledCount: Number(row?.cancelledCount ?? 0),
      cancelledAmount: Number(row?.cancelledAmount ?? 0),
      legacyCount: Number(row?.legacyCount ?? 0),
      erpNativeCount: Number(row?.erpNativeCount ?? 0),
      distinctCustomerCount: Number(row?.distinctCustomerCount ?? 0),
      withDiscountCount: Number(row?.withDiscountCount ?? 0),
      withNotesCount: Number(row?.withNotesCount ?? 0),
      factoryFulfillmentCount: Number(row?.factoryFulfillmentCount ?? 0),
      deliveryAddressCount: Number(row?.deliveryAddressCount ?? 0),
      withDeliveryTimeCount: Number(row?.withDeliveryTimeCount ?? 0),
      startedCount: Number(row?.startedCount ?? 0),
      activeLineCount: Number(lineRow?.activeLineCount ?? 0),
      cancelledLineCount: Number(lineRow?.cancelledLineCount ?? 0),
      productLineCount: Number(lineRow?.productLineCount ?? 0),
      materialLineCount: Number(lineRow?.materialLineCount ?? 0),
      unpricedLineCount: Number(lineRow?.unpricedLineCount ?? 0),
    };
  }

  private async getByMonth(where: SQL | undefined) {
    const monthExpr = sql<string>`to_char(${contracts.createdAt}, 'YYYY-MM')`;

    const rows = await this.db
      .select({
        month: monthExpr,
        contractCount: count(),
        totalAmount: pricedAmount,
      })
      .from(contracts)
      .where(where)
      .groupBy(monthExpr)
      .orderBy(asc(monthExpr));

    return rows.map((row) => ({
      month: row.month,
      contractCount: Number(row.contractCount),
      totalAmount: Number(row.totalAmount),
    }));
  }

  private async getByOrigin(where: SQL | undefined) {
    const originExpr = contractOriginExpr;

    const rows = await this.db
      .select({
        origin: originExpr,
        contractCount: count(),
        totalAmount: pricedAmount,
        unpricedCount,
      })
      .from(contracts)
      .where(where)
      .groupBy(originExpr);

    const byKey = new Map(
      rows.map((row) => [
        row.origin,
        {
          origin: row.origin,
          contractCount: Number(row.contractCount),
          totalAmount: Number(row.totalAmount),
          unpricedCount: Number(row.unpricedCount),
        },
      ]),
    );

    return ORIGIN_VALUES.map(
      (origin) =>
        byKey.get(origin) ?? {
          origin,
          contractCount: 0,
          totalAmount: 0,
          unpricedCount: 0,
        },
    );
  }

  private async getByLineKind(activeLinesWhere: SQL) {
    const isProduct = sql`${contractItems.itemType} = ${LINE_ITEM_TYPES.PRODUCT}`;
    const isSuppliedProduct = sql`${contractItems.itemType} = ${LINE_ITEM_TYPES.MATERIAL} and ${materials.materialType} = ${MATERIAL_TYPES.SUPPLIED_PRODUCTS}`;
    const isMaterial = sql`${contractItems.itemType} = ${LINE_ITEM_TYPES.MATERIAL} and (${materials.materialType} is null or ${materials.materialType} <> ${MATERIAL_TYPES.SUPPLIED_PRODUCTS})`;

    const [row] = await this.db
      .select({
        productLineCount: sql<number>`count(*) filter (where ${isProduct})`,
        productContractCount: sql<number>`count(distinct ${contracts.id}) filter (where ${isProduct})`,
        productTotalQuantity: sql<number>`coalesce(sum(case when ${isProduct} then ${contractItems.quantity} else null end), 0)`,
        productTotalAmount: sql<number>`coalesce(sum(case when ${isProduct} then ${contractItems.quantity} * ${contractItems.unitPrice} else null end), 0)`,
        productUnpricedLineCount: sql<number>`count(*) filter (where ${isProduct} and ${contractItems.unitPrice} is null)`,
        suppliedLineCount: sql<number>`count(*) filter (where ${isSuppliedProduct})`,
        suppliedContractCount: sql<number>`count(distinct ${contracts.id}) filter (where ${isSuppliedProduct})`,
        suppliedTotalQuantity: sql<number>`coalesce(sum(case when ${isSuppliedProduct} then ${contractItems.quantity} else null end), 0)`,
        suppliedTotalAmount: sql<number>`coalesce(sum(case when ${isSuppliedProduct} then ${contractItems.quantity} * ${contractItems.unitPrice} else null end), 0)`,
        suppliedUnpricedLineCount: sql<number>`count(*) filter (where ${isSuppliedProduct} and ${contractItems.unitPrice} is null)`,
        materialLineCount: sql<number>`count(*) filter (where ${isMaterial})`,
        materialContractCount: sql<number>`count(distinct ${contracts.id}) filter (where ${isMaterial})`,
        materialTotalQuantity: sql<number>`coalesce(sum(case when ${isMaterial} then ${contractItems.quantity} else null end), 0)`,
        materialTotalAmount: sql<number>`coalesce(sum(case when ${isMaterial} then ${contractItems.quantity} * ${contractItems.unitPrice} else null end), 0)`,
        materialUnpricedLineCount: sql<number>`count(*) filter (where ${isMaterial} and ${contractItems.unitPrice} is null)`,
      })
      .from(contractItems)
      .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
      .leftJoin(materials, eq(contractItems.materialCode, materials.code))
      .where(activeLinesWhere);

    return [
      {
        kind: 'product' as const,
        lineCount: Number(row?.productLineCount ?? 0),
        contractCount: Number(row?.productContractCount ?? 0),
        totalQuantity: Number(row?.productTotalQuantity ?? 0),
        totalAmount: Number(row?.productTotalAmount ?? 0),
        unpricedLineCount: Number(row?.productUnpricedLineCount ?? 0),
      },
      {
        kind: 'supplied_product' as const,
        lineCount: Number(row?.suppliedLineCount ?? 0),
        contractCount: Number(row?.suppliedContractCount ?? 0),
        totalQuantity: Number(row?.suppliedTotalQuantity ?? 0),
        totalAmount: Number(row?.suppliedTotalAmount ?? 0),
        unpricedLineCount: Number(row?.suppliedUnpricedLineCount ?? 0),
      },
      {
        kind: 'material' as const,
        lineCount: Number(row?.materialLineCount ?? 0),
        contractCount: Number(row?.materialContractCount ?? 0),
        totalQuantity: Number(row?.materialTotalQuantity ?? 0),
        totalAmount: Number(row?.materialTotalAmount ?? 0),
        unpricedLineCount: Number(row?.materialUnpricedLineCount ?? 0),
      },
    ];
  }

  private async getTopCustomers(where: SQL | undefined) {
    const rows = await this.db
      .select({
        customerId: customers.id,
        customerName: customers.name,
        contractCount: count(),
        totalAmount: pricedAmount,
        unpricedCount,
      })
      .from(contracts)
      .innerJoin(customers, eq(contracts.customerId, customers.id))
      .where(where)
      .groupBy(customers.id, customers.name)
      .orderBy(desc(pricedAmount), desc(count()), asc(customers.name))
      .limit(TOP_CUSTOMERS_LIMIT);

    return rows.map((row) => ({
      customerId: row.customerId,
      customerName: row.customerName,
      contractCount: Number(row.contractCount),
      totalAmount: Number(row.totalAmount),
      unpricedCount: Number(row.unpricedCount),
    }));
  }

  private async getTopProducts(activeLinesWhere: SQL, sort: TopSort) {
    const where = and(
      activeLinesWhere,
      eq(contractItems.itemType, LINE_ITEM_TYPES.PRODUCT),
      sql`${contractItems.productCode} is not null`,
    );

    const rows = await this.db
      .select({
        productCode: products.code,
        productTitle: products.title,
        lineCount: count(),
        contractCount: contractCountExpr,
        totalQuantity: lineQuantitySum,
        totalAmount: lineAmountSum,
        unpricedLineCount,
      })
      .from(contractItems)
      .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
      .innerJoin(products, eq(contractItems.productCode, products.code))
      .where(where)
      .groupBy(products.code, products.title)
      .orderBy(...this.topRankingOrderBy(sort, products.title))
      .limit(TOP_PRODUCTS_LIMIT);

    return rows.map((row) => ({
      productCode: row.productCode,
      productTitle: row.productTitle,
      lineCount: Number(row.lineCount),
      contractCount: Number(row.contractCount),
      totalQuantity: Number(row.totalQuantity),
      totalAmount: Number(row.totalAmount),
      unpricedLineCount: Number(row.unpricedLineCount),
    }));
  }

  private async getTopSuppliedProducts(activeLinesWhere: SQL, sort: TopSort) {
    const where = and(
      activeLinesWhere,
      eq(contractItems.itemType, LINE_ITEM_TYPES.MATERIAL),
      eq(materials.materialType, MATERIAL_TYPES.SUPPLIED_PRODUCTS),
      sql`${contractItems.materialCode} is not null`,
    );

    const rows = await this.db
      .select({
        materialCode: materials.code,
        materialTitle: materials.title,
        lineCount: count(),
        contractCount: contractCountExpr,
        totalQuantity: lineQuantitySum,
        totalAmount: lineAmountSum,
        unpricedLineCount,
      })
      .from(contractItems)
      .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
      .innerJoin(materials, eq(contractItems.materialCode, materials.code))
      .where(where)
      .groupBy(materials.code, materials.title)
      .orderBy(...this.topRankingOrderBy(sort, materials.title))
      .limit(TOP_SUPPLIED_PRODUCTS_LIMIT);

    return rows.map((row) => ({
      materialCode: row.materialCode,
      materialTitle: row.materialTitle,
      lineCount: Number(row.lineCount),
      contractCount: Number(row.contractCount),
      totalQuantity: Number(row.totalQuantity),
      totalAmount: Number(row.totalAmount),
      unpricedLineCount: Number(row.unpricedLineCount),
    }));
  }

  private async getTopMaterials(activeLinesWhere: SQL, sort: TopSort) {
    const where = and(
      activeLinesWhere,
      eq(contractItems.itemType, LINE_ITEM_TYPES.MATERIAL),
      sql`${materials.materialType} is distinct from ${MATERIAL_TYPES.SUPPLIED_PRODUCTS}`,
      sql`${contractItems.materialCode} is not null`,
    );

    const rows = await this.db
      .select({
        materialCode: materials.code,
        materialTitle: materials.title,
        lineCount: count(),
        contractCount: contractCountExpr,
        totalQuantity: lineQuantitySum,
        totalAmount: lineAmountSum,
        unpricedLineCount,
      })
      .from(contractItems)
      .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
      .innerJoin(materials, eq(contractItems.materialCode, materials.code))
      .where(where)
      .groupBy(materials.code, materials.title)
      .orderBy(...this.topRankingOrderBy(sort, materials.title))
      .limit(TOP_MATERIALS_LIMIT);

    return rows.map((row) => ({
      materialCode: row.materialCode,
      materialTitle: row.materialTitle,
      lineCount: Number(row.lineCount),
      contractCount: Number(row.contractCount),
      totalQuantity: Number(row.totalQuantity),
      totalAmount: Number(row.totalAmount),
      unpricedLineCount: Number(row.unpricedLineCount),
    }));
  }

  public async getItemSales(params: {
    from?: string;
    to?: string;
    sort?: string;
    mainCategoryId?: string;
    subCategoryId?: string;
    scope?: string;
  }) {
    const sort = this.resolveTopSort(params.sort);
    const scope = this.resolveItemSalesScope(params.scope);
    const categoryFilters = {
      mainCategoryId: params.mainCategoryId?.trim() || undefined,
      subCategoryId: params.subCategoryId?.trim() || undefined,
    };
    const dateRange = this.buildDateRange(params.from, params.to);
    const activeLinesWhere = this.activeLinesWhere(dateRange);
    const includeProducts = scope === 'all' || scope === 'product';
    const includeSupplied = scope === 'all' || scope === 'supplied_product';
    const includeMaterials = scope === 'all' || scope === 'material';

    const [
      productKind,
      suppliedKind,
      materialKind,
      byMainCategory,
      bySubCategory,
      productsList,
      suppliedProducts,
      materialsList,
    ] = await Promise.all([
      includeProducts ? this.getItemSalesProductKindStats(activeLinesWhere, categoryFilters) : Promise.resolve(null),
      includeSupplied ? this.getItemSalesMaterialKindStats(activeLinesWhere, 'supplied') : Promise.resolve(null),
      includeMaterials ? this.getItemSalesMaterialKindStats(activeLinesWhere, 'warehouse') : Promise.resolve(null),
      includeProducts ? this.getItemSalesByMainCategory(activeLinesWhere, sort, categoryFilters) : Promise.resolve([]),
      includeProducts ? this.getItemSalesBySubCategory(activeLinesWhere, sort, categoryFilters) : Promise.resolve([]),
      includeProducts ? this.getItemSalesProducts(activeLinesWhere, sort, categoryFilters) : Promise.resolve([]),
      includeSupplied
        ? this.getItemSalesMaterials(activeLinesWhere, sort, [MATERIAL_TYPES.SUPPLIED_PRODUCTS])
        : Promise.resolve([]),
      includeMaterials
        ? this.getItemSalesMaterials(activeLinesWhere, sort, [...WAREHOUSE_MATERIAL_TYPES])
        : Promise.resolve([]),
    ]);

    const byKind = [
      ...(productKind ? [productKind] : []),
      ...(suppliedKind ? [suppliedKind] : []),
      ...(materialKind ? [materialKind] : []),
    ];

    return {
      byKind,
      byMainCategory,
      bySubCategory,
      products: productsList,
      suppliedProducts,
      materials: materialsList,
      sort,
      scope,
      mainCategoryId: categoryFilters.mainCategoryId ?? null,
      subCategoryId: categoryFilters.subCategoryId ?? null,
    };
  }

  public async getCustomerSales(params: { customerId: string; from?: string; to?: string; sort?: string }) {
    const customerId = params.customerId?.trim();
    if (!customerId) {
      throw new NotFoundException(translate('Customer is required.', 'العميل مطلوب.'));
    }

    // Non-UUID ids would make Postgres throw; treat them as unknown customers.
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(customerId);
    const [customer] = isUuid
      ? await this.db
          .select({ id: customers.id, code: customers.code, name: customers.name })
          .from(customers)
          .where(eq(customers.id, customerId))
          .limit(1)
      : [];

    if (!customer) {
      throw new NotFoundException(translate('Customer does not exist.', 'العميل غير موجود.'));
    }

    const sort = this.resolveTopSort(params.sort);
    const dateRange = this.buildDateRange(params.from, params.to);
    const where = this.contractsWhere(dateRange, customer.id);
    const activeLinesWhere = this.activeLinesWhere(dateRange, customer.id);

    const [overview, byMonth, byLineKind, contractRows, productsList, suppliedProducts, materialsList] = await Promise.all([
      this.getOverview(where),
      this.getByMonth(where),
      this.getByLineKind(activeLinesWhere),
      this.getCustomerContracts(where),
      this.getItemSalesProducts(activeLinesWhere, sort, {}),
      this.getItemSalesMaterials(activeLinesWhere, sort, [MATERIAL_TYPES.SUPPLIED_PRODUCTS]),
      this.getItemSalesMaterials(activeLinesWhere, sort, [...WAREHOUSE_MATERIAL_TYPES]),
    ]);

    return {
      customer,
      overview,
      byMonth,
      byLineKind,
      contracts: contractRows,
      products: productsList,
      suppliedProducts,
      materials: materialsList,
      sort,
    };
  }

  private async getCustomerContracts(where: SQL | undefined) {
    const activeLineCount = sql<number>`count(${contractItems.id}) filter (where ${contractItems.cancelledAt} is null)`;

    const rows = await this.db
      .select({
        id: contracts.id,
        code: contracts.code,
        legacyNumber: contracts.legacyNumber,
        createdAt: contracts.createdAt,
        startedAt: contracts.startedAt,
        completedAt: contracts.completedAt,
        cancelledAt: contracts.cancelledAt,
        deliveryTime: contracts.deliveryTime,
        totalAmount: contracts.totalAmount,
        discountPct: contracts.discountPct,
        origin: contractOriginExpr,
        isFactoryFulfillment: sql<boolean>`${contracts.deliveryAddressId} is null`,
        activeLineCount,
      })
      .from(contracts)
      .leftJoin(contractItems, eq(contractItems.contractId, contracts.id))
      .where(where)
      .groupBy(contracts.id)
      .orderBy(desc(contracts.createdAt), desc(contracts.code));

    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      legacyNumber: row.legacyNumber,
      createdAt: row.createdAt,
      startedAt: row.startedAt,
      completedAt: row.completedAt,
      cancelledAt: row.cancelledAt,
      deliveryTime: row.deliveryTime,
      totalAmount: row.totalAmount == null ? null : Number(row.totalAmount),
      discountPct: row.discountPct == null ? null : Number(row.discountPct),
      origin: row.origin,
      isFactoryFulfillment: Boolean(row.isFactoryFulfillment),
      activeLineCount: Number(row.activeLineCount),
    }));
  }

  private resolveItemSalesScope(scope?: string): 'all' | 'product' | 'supplied_product' | 'material' {
    if (scope === 'product' || scope === 'supplied_product' || scope === 'material') return scope;
    return 'all';
  }

  public async getProductHistory(params: { productCode: string; from?: string; to?: string }) {
    const productCode = params.productCode?.trim();
    if (!productCode) {
      throw new NotFoundException(translate('Product code is required.', 'رمز المنتج مطلوب.'));
    }

    const [product] = await this.db
      .select({
        code: products.code,
        title: products.title,
        sourceType: products.sourceType,
      })
      .from(products)
      .where(eq(products.code, productCode))
      .limit(1);

    if (!product) {
      throw new NotFoundException(
        translate(`Product with code ${productCode} does not exist.`, `لا يوجد منتج بالرمز ${productCode}.`),
      );
    }

    const dateRange = this.buildDateRange(params.from, params.to);
    const where = and(
      this.activeLinesWhere(dateRange),
      eq(contractItems.itemType, LINE_ITEM_TYPES.PRODUCT),
      eq(contractItems.productCode, productCode),
    )!;

    const rows = await this.db
      .select({
        contractItemId: contractItems.id,
        contractId: contracts.id,
        contractCode: contracts.code,
        contractCreatedAt: contracts.createdAt,
        customerId: customers.id,
        customerName: customers.name,
        quantity: contractItems.quantity,
        unitPrice: contractItems.unitPrice,
        dimensionId: productDimensions.id,
        dimensionLength: productDimensions.length,
        dimensionDepth: productDimensions.depth,
        dimensionDiameter: productDimensions.diameter,
        dimensionHeight: productDimensions.height,
      })
      .from(contractItems)
      .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
      .innerJoin(customers, eq(contracts.customerId, customers.id))
      .leftJoin(productDimensions, eq(contractItems.productDimensionId, productDimensions.id))
      .where(where)
      .orderBy(asc(contracts.createdAt), asc(contractItems.id));

    const entries = rows.map((row) => {
      const quantity = Number(row.quantity);
      const unitPrice = row.unitPrice == null ? null : Number(row.unitPrice);
      return {
        contractItemId: row.contractItemId,
        contractId: row.contractId,
        contractCode: row.contractCode,
        contractCreatedAt: row.contractCreatedAt,
        customerId: row.customerId,
        customerName: row.customerName,
        quantity,
        unitPrice,
        amount: unitPrice == null ? null : quantity * unitPrice,
        productDimension: row.dimensionId
          ? {
              id: row.dimensionId,
              length: row.dimensionLength == null ? null : Number(row.dimensionLength),
              depth: row.dimensionDepth == null ? null : Number(row.dimensionDepth),
              diameter: row.dimensionDiameter == null ? null : Number(row.dimensionDiameter),
              height: Number(row.dimensionHeight),
            }
          : null,
      };
    });

    const pricedEntries = entries.filter((entry) => entry.amount != null);
    const totalQuantity = entries.reduce((sum, entry) => sum + entry.quantity, 0);
    const totalAmount = pricedEntries.reduce((sum, entry) => sum + (entry.amount ?? 0), 0);

    return {
      product,
      overview: {
        lineCount: entries.length,
        contractCount: new Set(entries.map((entry) => entry.contractId)).size,
        totalQuantity,
        totalAmount,
        unpricedLineCount: entries.length - pricedEntries.length,
      },
      entries,
    };
  }

  private async getItemSalesProductKindStats(
    activeLinesWhere: SQL,
    categoryFilters: { mainCategoryId?: string; subCategoryId?: string },
  ) {
    const where = this.productLinesWhere(activeLinesWhere, categoryFilters);
    const query = this.db
      .select({
        lineCount: count(),
        contractCount: contractCountExpr,
        totalQuantity: lineQuantitySum,
        totalAmount: lineAmountSum,
        unpricedLineCount,
      })
      .from(contractItems)
      .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
      .innerJoin(products, eq(contractItems.productCode, products.code))
      .innerJoin(productCategorySubs, eq(products.subCategoryId, productCategorySubs.id))
      .innerJoin(productCategoryMains, eq(productCategorySubs.mainCategoryId, productCategoryMains.id))
      .where(where);

    const [row] = await query;

    return {
      kind: 'product' as const,
      lineCount: Number(row?.lineCount ?? 0),
      contractCount: Number(row?.contractCount ?? 0),
      totalQuantity: Number(row?.totalQuantity ?? 0),
      totalAmount: Number(row?.totalAmount ?? 0),
      unpricedLineCount: Number(row?.unpricedLineCount ?? 0),
    };
  }

  private async getItemSalesMaterialKindStats(activeLinesWhere: SQL, mode: 'supplied' | 'warehouse') {
    const materialCondition =
      mode === 'supplied'
        ? eq(materials.materialType, MATERIAL_TYPES.SUPPLIED_PRODUCTS)
        : sql`${materials.materialType} is distinct from ${MATERIAL_TYPES.SUPPLIED_PRODUCTS}`;

    const where = and(
      activeLinesWhere,
      eq(contractItems.itemType, LINE_ITEM_TYPES.MATERIAL),
      materialCondition,
      sql`${contractItems.materialCode} is not null`,
    )!;

    const [row] = await this.db
      .select({
        lineCount: count(),
        contractCount: contractCountExpr,
        totalQuantity: lineQuantitySum,
        totalAmount: lineAmountSum,
        unpricedLineCount,
      })
      .from(contractItems)
      .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
      .innerJoin(materials, eq(contractItems.materialCode, materials.code))
      .where(where);

    return {
      kind: mode === 'supplied' ? 'supplied_product' : 'material',
      lineCount: Number(row?.lineCount ?? 0),
      contractCount: Number(row?.contractCount ?? 0),
      totalQuantity: Number(row?.totalQuantity ?? 0),
      totalAmount: Number(row?.totalAmount ?? 0),
      unpricedLineCount: Number(row?.unpricedLineCount ?? 0),
    };
  }

  private productLinesWhere(
    activeLinesWhere: SQL,
    categoryFilters: { mainCategoryId?: string; subCategoryId?: string } = {},
  ) {
    const conditions: SQL[] = [
      activeLinesWhere,
      eq(contractItems.itemType, LINE_ITEM_TYPES.PRODUCT),
      sql`${contractItems.productCode} is not null`,
    ];
    if (categoryFilters.mainCategoryId) {
      conditions.push(eq(productCategoryMains.id, categoryFilters.mainCategoryId));
    }
    if (categoryFilters.subCategoryId) {
      conditions.push(eq(productCategorySubs.id, categoryFilters.subCategoryId));
    }
    return and(...conditions)!;
  }

  private async getItemSalesByMainCategory(
    activeLinesWhere: SQL,
    sort: TopSort,
    categoryFilters: { mainCategoryId?: string; subCategoryId?: string },
  ) {
    const where = this.productLinesWhere(activeLinesWhere, categoryFilters);
    const productCountExpr = countDistinct(products.code);

    const rows = await this.db
      .select({
        mainCategoryId: productCategoryMains.id,
        mainCategoryTitle: productCategoryMains.title,
        productCount: productCountExpr,
        lineCount: count(),
        contractCount: contractCountExpr,
        totalQuantity: lineQuantitySum,
        totalAmount: lineAmountSum,
        unpricedLineCount,
      })
      .from(contractItems)
      .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
      .innerJoin(products, eq(contractItems.productCode, products.code))
      .innerJoin(productCategorySubs, eq(products.subCategoryId, productCategorySubs.id))
      .innerJoin(productCategoryMains, eq(productCategorySubs.mainCategoryId, productCategoryMains.id))
      .where(where)
      .groupBy(productCategoryMains.id, productCategoryMains.title)
      .orderBy(...this.itemSalesCategoryOrderBy(sort, productCategoryMains.title));

    return rows.map((row) => ({
      mainCategoryId: row.mainCategoryId,
      mainCategoryTitle: row.mainCategoryTitle,
      productCount: Number(row.productCount),
      lineCount: Number(row.lineCount),
      contractCount: Number(row.contractCount),
      totalQuantity: Number(row.totalQuantity),
      totalAmount: Number(row.totalAmount),
      unpricedLineCount: Number(row.unpricedLineCount),
    }));
  }

  private async getItemSalesBySubCategory(
    activeLinesWhere: SQL,
    sort: TopSort,
    categoryFilters: { mainCategoryId?: string; subCategoryId?: string },
  ) {
    const where = this.productLinesWhere(activeLinesWhere, categoryFilters);
    const productCountExpr = countDistinct(products.code);

    const rows = await this.db
      .select({
        mainCategoryId: productCategoryMains.id,
        mainCategoryTitle: productCategoryMains.title,
        subCategoryId: productCategorySubs.id,
        subCategoryTitle: productCategorySubs.title,
        productCount: productCountExpr,
        lineCount: count(),
        contractCount: contractCountExpr,
        totalQuantity: lineQuantitySum,
        totalAmount: lineAmountSum,
        unpricedLineCount,
      })
      .from(contractItems)
      .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
      .innerJoin(products, eq(contractItems.productCode, products.code))
      .innerJoin(productCategorySubs, eq(products.subCategoryId, productCategorySubs.id))
      .innerJoin(productCategoryMains, eq(productCategorySubs.mainCategoryId, productCategoryMains.id))
      .where(where)
      .groupBy(productCategoryMains.id, productCategoryMains.title, productCategorySubs.id, productCategorySubs.title)
      .orderBy(asc(productCategoryMains.title), ...this.itemSalesCategoryOrderBy(sort, productCategorySubs.title));

    return rows.map((row) => ({
      mainCategoryId: row.mainCategoryId,
      mainCategoryTitle: row.mainCategoryTitle,
      subCategoryId: row.subCategoryId,
      subCategoryTitle: row.subCategoryTitle,
      productCount: Number(row.productCount),
      lineCount: Number(row.lineCount),
      contractCount: Number(row.contractCount),
      totalQuantity: Number(row.totalQuantity),
      totalAmount: Number(row.totalAmount),
      unpricedLineCount: Number(row.unpricedLineCount),
    }));
  }

  private itemSalesCategoryOrderBy(
    sort: TopSort,
    titleColumn: typeof productCategoryMains.title | typeof productCategorySubs.title,
  ) {
    switch (sort) {
      case 'amount':
        return [desc(lineAmountSum), desc(lineQuantitySum), desc(contractCountExpr), asc(titleColumn)] as const;
      case 'contracts':
        return [desc(contractCountExpr), desc(lineQuantitySum), desc(lineAmountSum), asc(titleColumn)] as const;
      case 'quantity':
      default:
        return [desc(lineQuantitySum), desc(lineAmountSum), desc(contractCountExpr), asc(titleColumn)] as const;
    }
  }

  private async getItemSalesProducts(
    activeLinesWhere: SQL,
    sort: TopSort,
    categoryFilters: { mainCategoryId?: string; subCategoryId?: string },
  ) {
    const where = this.productLinesWhere(activeLinesWhere, categoryFilters);

    const rows = await this.db
      .select({
        code: products.code,
        title: products.title,
        mainCategoryId: productCategoryMains.id,
        mainCategoryTitle: productCategoryMains.title,
        subCategoryId: productCategorySubs.id,
        subCategoryTitle: productCategorySubs.title,
        lineCount: count(),
        contractCount: contractCountExpr,
        totalQuantity: lineQuantitySum,
        totalAmount: lineAmountSum,
        unpricedLineCount,
      })
      .from(contractItems)
      .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
      .innerJoin(products, eq(contractItems.productCode, products.code))
      .innerJoin(productCategorySubs, eq(products.subCategoryId, productCategorySubs.id))
      .innerJoin(productCategoryMains, eq(productCategorySubs.mainCategoryId, productCategoryMains.id))
      .where(where)
      .groupBy(
        products.code,
        products.title,
        productCategoryMains.id,
        productCategoryMains.title,
        productCategorySubs.id,
        productCategorySubs.title,
      )
      .orderBy(asc(productCategoryMains.title), ...this.topRankingOrderBy(sort, products.title));

    return rows.map((row) => ({
      code: row.code,
      title: row.title,
      mainCategoryId: row.mainCategoryId,
      mainCategoryTitle: row.mainCategoryTitle,
      subCategoryId: row.subCategoryId,
      subCategoryTitle: row.subCategoryTitle,
      lineCount: Number(row.lineCount),
      contractCount: Number(row.contractCount),
      totalQuantity: Number(row.totalQuantity),
      totalAmount: Number(row.totalAmount),
      unpricedLineCount: Number(row.unpricedLineCount),
    }));
  }

  private async getItemSalesMaterials(
    activeLinesWhere: SQL,
    sort: TopSort,
    materialTypes: (typeof MATERIAL_TYPES)[keyof typeof MATERIAL_TYPES][],
  ) {
    const where = and(
      activeLinesWhere,
      eq(contractItems.itemType, LINE_ITEM_TYPES.MATERIAL),
      inArray(materials.materialType, materialTypes),
      sql`${contractItems.materialCode} is not null`,
    );

    const rows = await this.db
      .select({
        code: materials.code,
        title: materials.title,
        materialType: materials.materialType,
        mainCategoryId: materialCategoryMains.id,
        mainCategoryTitle: materialCategoryMains.title,
        subCategoryId: materialCategorySubs.id,
        subCategoryTitle: materialCategorySubs.title,
        lineCount: count(),
        contractCount: contractCountExpr,
        totalQuantity: lineQuantitySum,
        totalAmount: lineAmountSum,
        unpricedLineCount,
      })
      .from(contractItems)
      .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
      .innerJoin(materials, eq(contractItems.materialCode, materials.code))
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .innerJoin(materialCategoryMains, eq(materialCategorySubs.mainCategoryId, materialCategoryMains.id))
      .where(where)
      .groupBy(
        materials.code,
        materials.title,
        materials.materialType,
        materialCategoryMains.id,
        materialCategoryMains.title,
        materialCategorySubs.id,
        materialCategorySubs.title,
      )
      .orderBy(asc(materialCategoryMains.title), ...this.topRankingOrderBy(sort, materials.title));

    return rows.map((row) => ({
      code: row.code,
      title: row.title,
      materialType: row.materialType,
      mainCategoryId: row.mainCategoryId,
      mainCategoryTitle: row.mainCategoryTitle,
      subCategoryId: row.subCategoryId,
      subCategoryTitle: row.subCategoryTitle,
      lineCount: Number(row.lineCount),
      contractCount: Number(row.contractCount),
      totalQuantity: Number(row.totalQuantity),
      totalAmount: Number(row.totalAmount),
      unpricedLineCount: Number(row.unpricedLineCount),
    }));
  }
}
