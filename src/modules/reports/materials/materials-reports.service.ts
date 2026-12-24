import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DRIZZLE, type DrizzleDB } from 'src/database/database.constants';
import {
  contracts,
  customers,
  inventoryTransactionItems,
  inventoryTransactions,
  legacyIssuePermitItems,
  legacyIssuePermits,
  maintenanceOrders,
  materialCategoryMains,
  materialCategorySubs,
  materialPurchaseOrders,
  materialPurchaseReceipts,
  materials,
  materialUnitConversions,
  outsourcingOrders,
  outsourcingReceipts,
  productionPlanBatches,
  productionPlanItems,
  productionPlans,
  suppliers,
  users,
} from 'src/database/schema';
import type { MaterialUnitConversionSummary } from 'src/utils/extras/material-unit-conversions-extra';
import { getKnownConversionFactorToBase, resolveConversionFactor, toBaseQuantity } from 'src/utils/helpers/unit-conversion';
import {
  INVENTORY_TRANSACTION_TYPES,
  LEGACY_ISSUE_PERMIT_MAINTENANCE_ORDER_TYPE_VALUES,
  LEGACY_ISSUE_PERMIT_TYPE_VALUES,
  LEGACY_ISSUE_PERMIT_TYPES,
  MATERIAL_TYPE_VALUES,
  PRODUCTION_SUB_DEPARTMENT_VALUES,
} from 'src/utils/constants';
import { translate } from 'src/utils/i18n/translate';
import type { MaterialUnit } from 'src/utils/types';

const STOCK_STATUS_VALUES = ['out_of_stock', 'low_stock', 'in_stock'] as const;

type StockStatus = (typeof STOCK_STATUS_VALUES)[number];

type InventoryTransactionType = (typeof INVENTORY_TRANSACTION_TYPES)[keyof typeof INVENTORY_TRANSACTION_TYPES];

const INVENTORY_SOURCE_KINDS = {
  MATERIAL_PURCHASE_RECEIPT: 'material_purchase_receipt',
  OUTSOURCING_RECEIPT: 'outsourcing_receipt',
  OUTSOURCING_ORDER: 'outsourcing_order',
  MAINTENANCE_ORDER: 'maintenance_order',
  PRODUCTION_PLAN: 'production_plan',
  CONTRACT: 'contract',
  LEGACY_ISSUE_PERMIT: 'legacy_issue_permit',
} as const;

type InventorySourceKind = (typeof INVENTORY_SOURCE_KINDS)[keyof typeof INVENTORY_SOURCE_KINDS];

type InventorySourceOrder = {
  id: string;
  code: string;
  supplierName: string | null;
  invoiceNumbers: string[];
};

type InventorySource = {
  kind: InventorySourceKind;
  id: string;
  code: string | null;
  /** Linked purchase / outsourcing order, with its supplier and supplier invoices. */
  order: InventorySourceOrder | null;
  /** Set only on legacy issue permit lines (legacy stock card). */
  legacyIssuePermit?: LegacyIssuePermitSource;
};

type LegacyIssuePermitSource = {
  issuePermitNumber: string;
  isSst: boolean;
  permitType: (typeof LEGACY_ISSUE_PERMIT_TYPE_VALUES)[number];
  issueOrderNumber: string | null;
  contractNumber: string | null;
  maintenanceOrderNumber: string | null;
  maintenanceOrderType: (typeof LEGACY_ISSUE_PERMIT_MAINTENANCE_ORDER_TYPE_VALUES)[number] | null;
  productionSubDepartment: (typeof PRODUCTION_SUB_DEPARTMENT_VALUES)[number] | null;
  customerName: string | null;
  hasMultipleCustomers: boolean;
};

type StockCardEntry = {
  itemId: string;
  transactionId: string;
  transactionCode: string;
  legacyNumber: string | null;
  transactionType: InventoryTransactionType;
  date: Date;
  notes: string | null;
  source: InventorySource | null;
  unitOfMeasurementSelected: MaterialUnit;
  quantity: number;
  signedQuantity: number | null;
  runningBalance: number;
};

/** A stock card line before the running balance is applied; legacy permit lines may lack a unit or quantity. */
type StockCardLine = Omit<StockCardEntry, 'signedQuantity' | 'runningBalance' | 'unitOfMeasurementSelected' | 'quantity'> & {
  unitOfMeasurementSelected: MaterialUnit | null;
  quantity: number | null;
};

function toInvoiceNumbers(value: (string | null)[] | null | undefined): string[] {
  return (value ?? []).filter((item): item is string => typeof item === 'string' && item.trim() !== '');
}

/** Rounding noise from repeated unit conversions should not flip a zero balance. */
const QUANTITY_EPSILON = 1e-9;

const TOP_MATERIALS_LIMIT = 10;
const LOW_STOCK_LIMIT = 20;
const LEGACY_ISSUE_PERMIT_TOP_MATERIALS_LIMIT = 15;
const LEGACY_ISSUE_PERMIT_TOP_CUSTOMERS_LIMIT = 10;
const LEGACY_ISSUE_PERMIT_TOP_CREATORS_LIMIT = 10;
const LEGACY_ISSUE_PERMIT_NOTES_LIST_LIMIT = 30;

@Injectable()
export class MaterialsReportsService {
  constructor(@Inject(DRIZZLE) private db: DrizzleDB) {}

  public async getInventorySummary() {
    const active = isNull(materials.deletedAt);
    const valueExpr = sql<number>`coalesce(${materials.quantity}, 0) * coalesce(${materials.unitPrice}, 0)`;
    const openingValueExpr = sql<number>`coalesce(${materials.openingQuantity}, 0) * coalesce(${materials.openingUnitPrice}, 0)`;

    const [
      overviewRow,
      byMaterialTypeRows,
      byMainCategoryRows,
      stockStatusRows,
      topMaterialsByValue,
      topMaterialsByQuantity,
      lowStockMaterials,
    ] = await Promise.all([
      this.getOverview(active, valueExpr, openingValueExpr),
      this.getByMaterialType(active, valueExpr),
      this.getByMainCategory(active, valueExpr),
      this.getStockStatus(active, valueExpr),
      this.getTopMaterialsByValue(active, valueExpr, TOP_MATERIALS_LIMIT),
      this.getTopMaterialsByQuantity(active, valueExpr, TOP_MATERIALS_LIMIT),
      this.getLowStockMaterials(active, LOW_STOCK_LIMIT),
    ]);

    return {
      overview: overviewRow,
      byMaterialType: byMaterialTypeRows,
      byMainCategory: byMainCategoryRows,
      stockStatus: stockStatusRows,
      topMaterialsByValue,
      topMaterialsByQuantity,
      lowStockMaterials,
    };
  }

  public async getCategoryStats(mainCategoryId: string) {
    const [category] = await this.db
      .select({ id: materialCategoryMains.id, title: materialCategoryMains.title })
      .from(materialCategoryMains)
      .where(eq(materialCategoryMains.id, mainCategoryId))
      .limit(1);

    if (!category) {
      throw new NotFoundException(
        translate(
          `Material main category with ID ${mainCategoryId} does not exist.`,
          `لا توجد فئة مواد رئيسية بالمعرف ${mainCategoryId}.`,
        ),
      );
    }

    const scoped = and(isNull(materials.deletedAt), eq(materialCategorySubs.mainCategoryId, mainCategoryId))!;
    const valueExpr = sql<number>`coalesce(${materials.quantity}, 0) * coalesce(${materials.unitPrice}, 0)`;
    const openingValueExpr = sql<number>`coalesce(${materials.openingQuantity}, 0) * coalesce(${materials.openingUnitPrice}, 0)`;

    const [
      overview,
      byMaterialType,
      stockStatus,
      bySubCategory,
      topMaterialsByValue,
      topMaterialsByQuantity,
      lowStockMaterials,
    ] = await Promise.all([
      this.getOverview(scoped, valueExpr, openingValueExpr, { joinSubs: true }),
      this.getByMaterialType(scoped, valueExpr, { joinSubs: true }),
      this.getStockStatus(scoped, valueExpr, { joinSubs: true }),
      this.getBySubCategory(scoped, valueExpr),
      this.getTopMaterialsByValue(scoped, valueExpr, TOP_MATERIALS_LIMIT, { joinSubs: true }),
      this.getTopMaterialsByQuantity(scoped, valueExpr, TOP_MATERIALS_LIMIT, { joinSubs: true }),
      this.getLowStockMaterials(scoped, LOW_STOCK_LIMIT, { joinSubs: true }),
    ]);

    return {
      category,
      overview,
      byMaterialType,
      stockStatus,
      bySubCategory,
      topMaterialsByValue,
      topMaterialsByQuantity,
      lowStockMaterials,
    };
  }

  /** Live on-hand stock per active material: openingQuantity + receipts - issues + returns, in base units. */
  public async getCurrentQuantities() {
    return this.buildCurrentQuantities({ includeLegacyIssuePermits: false });
  }

  /** Same as `getCurrentQuantities`, with non-cancelled legacy issue permit lines counted as additional issues. */
  public async getCurrentQuantitiesLegacy() {
    return this.buildCurrentQuantities({ includeLegacyIssuePermits: true });
  }

  private async buildCurrentQuantities({ includeLegacyIssuePermits }: { includeLegacyIssuePermits: boolean }) {
    const [materialRows, movementRows, conversionRows, legacyMovementRows] = await Promise.all([
      this.db
        .select({
          code: materials.code,
          legacyCode: materials.legacyCode,
          title: materials.title,
          materialType: materials.materialType,
          unitOfMeasurement: materials.unitOfMeasurement,
          openingQuantity: materials.openingQuantity,
          minimumStock: materials.minimumStock,
          subCategoryId: materialCategorySubs.id,
          subCategoryTitle: materialCategorySubs.title,
          subCategoryLegacyCode: materialCategorySubs.legacyCode,
          mainCategoryId: materialCategoryMains.id,
          mainCategoryTitle: materialCategoryMains.title,
          mainCategoryLegacyCode: materialCategoryMains.legacyCode,
        })
        .from(materials)
        .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
        .innerJoin(materialCategoryMains, eq(materialCategorySubs.mainCategoryId, materialCategoryMains.id))
        .where(isNull(materials.deletedAt))
        .orderBy(asc(materials.code)),
      this.db
        .select({
          materialCode: inventoryTransactionItems.materialCode,
          transactionType: inventoryTransactions.transactionType,
          unitOfMeasurementSelected: inventoryTransactionItems.unitOfMeasurementSelected,
          quantity: sql<string>`sum(${inventoryTransactionItems.quantity})`,
          lineCount: count(),
        })
        .from(inventoryTransactionItems)
        .innerJoin(inventoryTransactions, eq(inventoryTransactionItems.transactionId, inventoryTransactions.id))
        .innerJoin(materials, eq(inventoryTransactionItems.materialCode, materials.code))
        .where(isNull(materials.deletedAt))
        .groupBy(
          inventoryTransactionItems.materialCode,
          inventoryTransactions.transactionType,
          inventoryTransactionItems.unitOfMeasurementSelected,
        ),
      this.db
        .select({
          id: materialUnitConversions.id,
          materialCode: materialUnitConversions.materialCode,
          unit: materialUnitConversions.unit,
          conversionFactorToBase: materialUnitConversions.conversionFactorToBase,
        })
        .from(materialUnitConversions)
        .innerJoin(materials, eq(materialUnitConversions.materialCode, materials.code))
        .where(isNull(materials.deletedAt)),
      includeLegacyIssuePermits
        ? this.db
            .select({
              materialCode: legacyIssuePermitItems.materialCode,
              unitOfMeasurementSelected: legacyIssuePermitItems.unitOfMeasurementSelected,
              quantity: sql<string | null>`sum(${legacyIssuePermitItems.quantity})`,
              lineCount: count(),
              incompleteLineCount: sql<number>`count(*) filter (where ${legacyIssuePermitItems.quantity} is null)`,
            })
            .from(legacyIssuePermitItems)
            .innerJoin(legacyIssuePermits, eq(legacyIssuePermitItems.issuePermitId, legacyIssuePermits.id))
            .innerJoin(materials, eq(legacyIssuePermitItems.materialCode, materials.code))
            .where(
              and(
                isNull(materials.deletedAt),
                eq(legacyIssuePermits.isCancelled, false),
                isNotNull(legacyIssuePermitItems.materialCode),
              ),
            )
            .groupBy(legacyIssuePermitItems.materialCode, legacyIssuePermitItems.unitOfMeasurementSelected)
        : Promise.resolve([]),
    ]);

    const conversionsByCode = new Map<string, MaterialUnitConversionSummary[]>();
    for (const conversion of conversionRows) {
      const list = conversionsByCode.get(conversion.materialCode) ?? [];
      list.push({
        id: conversion.id,
        unit: conversion.unit as MaterialUnit,
        conversionFactorToBase: Number(conversion.conversionFactorToBase),
      });
      conversionsByCode.set(conversion.materialCode, list);
    }

    const movementsByCode = new Map<string, typeof movementRows>();
    for (const movement of movementRows) {
      const list = movementsByCode.get(movement.materialCode) ?? [];
      list.push(movement);
      movementsByCode.set(movement.materialCode, list);
    }

    const legacyMovementsByCode = new Map<string, typeof legacyMovementRows>();
    for (const movement of legacyMovementRows) {
      if (!movement.materialCode) continue;
      const list = legacyMovementsByCode.get(movement.materialCode) ?? [];
      list.push(movement);
      legacyMovementsByCode.set(movement.materialCode, list);
    }

    const rows = materialRows.map((material) => {
      const baseUnit = material.unitOfMeasurement as MaterialUnit;
      const unitConversions = conversionsByCode.get(material.code) ?? [];
      const conversions = unitConversions.map((row) => ({
        unit: row.unit as MaterialUnit,
        conversionFactorToBase: row.conversionFactorToBase,
      }));

      let receiptsQuantity = 0;
      let issuesQuantity = 0;
      let returnsQuantity = 0;
      let missingConversionCount = 0;

      for (const movement of movementsByCode.get(material.code) ?? []) {
        const lineUnit = movement.unitOfMeasurementSelected as MaterialUnit;
        if (!this.canConvertEnteredUnitToBase(lineUnit, baseUnit, conversions)) {
          missingConversionCount += Number(movement.lineCount);
          continue;
        }
        const baseQuantity = toBaseQuantity(
          Number(movement.quantity),
          resolveConversionFactor(lineUnit, baseUnit, conversions),
        );
        const transactionType = movement.transactionType as InventoryTransactionType;
        if (transactionType === INVENTORY_TRANSACTION_TYPES.RECEIPT) receiptsQuantity += baseQuantity;
        else if (transactionType === INVENTORY_TRANSACTION_TYPES.ISSUE) issuesQuantity += baseQuantity;
        else if (transactionType === INVENTORY_TRANSACTION_TYPES.RETURN) returnsQuantity += baseQuantity;
      }

      for (const movement of legacyMovementsByCode.get(material.code) ?? []) {
        const lineUnit = movement.unitOfMeasurementSelected;
        if (
          lineUnit == null ||
          movement.quantity == null ||
          !this.canConvertEnteredUnitToBase(lineUnit, baseUnit, conversions)
        ) {
          missingConversionCount += Number(movement.lineCount);
          continue;
        }
        missingConversionCount += Number(movement.incompleteLineCount);
        issuesQuantity += toBaseQuantity(
          Number(movement.quantity),
          resolveConversionFactor(lineUnit, baseUnit, conversions),
        );
      }

      const openingQuantity = Number(material.openingQuantity ?? 0);
      const currentQuantity = this.roundQuantity(openingQuantity + receiptsQuantity - issuesQuantity + returnsQuantity);
      const minimumStock = material.minimumStock == null ? null : Number(material.minimumStock);

      return {
        code: material.code,
        legacyCode: material.legacyCode,
        title: material.title,
        materialType: material.materialType,
        unitOfMeasurement: baseUnit,
        unitConversions,
        mainCategoryId: material.mainCategoryId,
        mainCategoryTitle: material.mainCategoryTitle,
        mainCategoryLegacyCode: material.mainCategoryLegacyCode,
        subCategoryId: material.subCategoryId,
        subCategoryTitle: material.subCategoryTitle,
        subCategoryLegacyCode: material.subCategoryLegacyCode,
        openingQuantity,
        receiptsQuantity: this.roundQuantity(receiptsQuantity),
        issuesQuantity: this.roundQuantity(issuesQuantity),
        returnsQuantity: this.roundQuantity(returnsQuantity),
        currentQuantity,
        minimumStock,
        stockStatus: this.deriveStockStatus(currentQuantity, minimumStock),
        missingConversionCount,
      };
    });

    return {
      generatedAt: new Date(),
      rows,
      missingConversionMaterialCount: rows.filter((row) => row.missingConversionCount > 0).length,
    };
  }

  /** Movement ledger for one material with a running balance in base units. */
  public async getStockCard(params: { materialCode?: string; from?: string; to?: string }) {
    return this.buildStockCard(params, { includeLegacyIssuePermits: false });
  }

  /** Same ledger as `getStockCard`, interleaved with non-cancelled legacy issue permit lines as issues. */
  public async getStockCardLegacy(params: { materialCode?: string; from?: string; to?: string }) {
    return this.buildStockCard(params, { includeLegacyIssuePermits: true });
  }

  private async buildStockCard(
    params: { materialCode?: string; from?: string; to?: string },
    { includeLegacyIssuePermits }: { includeLegacyIssuePermits: boolean },
  ) {
    const materialCode = params.materialCode?.trim();
    if (!materialCode) {
      throw new BadRequestException(translate('materialCode is required.', 'رمز المادة مطلوب.'));
    }

    const [material] = await this.db
      .select({
        code: materials.code,
        legacyCode: materials.legacyCode,
        title: materials.title,
        materialType: materials.materialType,
        unitOfMeasurement: materials.unitOfMeasurement,
        openingQuantity: materials.openingQuantity,
        minimumStock: materials.minimumStock,
        subCategoryId: materialCategorySubs.id,
        subCategoryTitle: materialCategorySubs.title,
        mainCategoryId: materialCategoryMains.id,
        mainCategoryTitle: materialCategoryMains.title,
      })
      .from(materials)
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .innerJoin(materialCategoryMains, eq(materialCategorySubs.mainCategoryId, materialCategoryMains.id))
      .where(eq(materials.code, materialCode))
      .limit(1);

    if (!material) {
      throw new NotFoundException(
        translate(`Material with code ${materialCode} does not exist.`, `لا توجد مادة بالرمز ${materialCode}.`),
      );
    }

    const dateRange = this.buildInclusiveDateRange(params.from, params.to);
    const materialPurchaseSupplier = alias(suppliers, 'mpo_supplier');
    const receiptOutsourcingOrder = alias(outsourcingOrders, 'receipt_outsourcing_order');
    const outsourcingSupplier = alias(suppliers, 'oso_supplier');
    const linkedOutsourcingOrderId = sql`coalesce(${inventoryTransactions.outsourcingOrderId}, ${outsourcingReceipts.outsourcingOrderId})`;

    const lineRows = await this.db
      .select({
        itemId: inventoryTransactionItems.id,
        transactionId: inventoryTransactions.id,
        transactionCode: inventoryTransactions.code,
        legacyNumber: inventoryTransactions.legacyNumber,
        transactionType: inventoryTransactions.transactionType,
        date: inventoryTransactions.createdAt,
        notes: inventoryTransactions.notes,
        unitOfMeasurementSelected: inventoryTransactionItems.unitOfMeasurementSelected,
        quantity: inventoryTransactionItems.quantity,
        materialPurchaseReceiptId: inventoryTransactions.materialPurchaseReceiptId,
        materialPurchaseReceiptCode: materialPurchaseReceipts.code,
        materialPurchaseOrderId: materialPurchaseOrders.id,
        materialPurchaseOrderCode: materialPurchaseOrders.code,
        materialPurchaseSupplierName: materialPurchaseSupplier.name,
        materialPurchaseInvoiceNumbers: sql<(string | null)[] | null>`(
          select coalesce(array_agg(si.invoice_number order by si.issued_at desc nulls last, si.created_at desc), '{}')
          from supplier_invoices si
          where si.material_purchase_order_id = ${materialPurchaseOrders.id}
        )`,
        outsourcingReceiptId: inventoryTransactions.outsourcingReceiptId,
        outsourcingReceiptCode: outsourcingReceipts.code,
        outsourcingOrderId: inventoryTransactions.outsourcingOrderId,
        outsourcingOrderCode: outsourcingOrders.code,
        linkedOutsourcingOrderId: receiptOutsourcingOrder.id,
        linkedOutsourcingOrderCode: receiptOutsourcingOrder.code,
        outsourcingSupplierName: outsourcingSupplier.name,
        outsourcingInvoiceNumbers: sql<(string | null)[] | null>`(
          select coalesce(array_agg(si.invoice_number order by si.issued_at desc nulls last, si.created_at desc), '{}')
          from supplier_invoices si
          where si.outsourcing_order_id = ${receiptOutsourcingOrder.id}
        )`,
        maintenanceOrderId: inventoryTransactions.maintenanceOrderId,
        maintenanceOrderCode: maintenanceOrders.code,
        productionPlanItemId: inventoryTransactions.productionPlanItemId,
        productionPlanId: productionPlans.id,
        productionPlanCode: productionPlans.code,
        contractId: inventoryTransactions.contractId,
        contractCode: contracts.code,
      })
      .from(inventoryTransactionItems)
      .innerJoin(inventoryTransactions, eq(inventoryTransactionItems.transactionId, inventoryTransactions.id))
      .leftJoin(materialPurchaseReceipts, eq(inventoryTransactions.materialPurchaseReceiptId, materialPurchaseReceipts.id))
      .leftJoin(materialPurchaseOrders, eq(materialPurchaseReceipts.materialPurchaseOrderId, materialPurchaseOrders.id))
      .leftJoin(materialPurchaseSupplier, eq(materialPurchaseOrders.supplierId, materialPurchaseSupplier.id))
      .leftJoin(outsourcingReceipts, eq(inventoryTransactions.outsourcingReceiptId, outsourcingReceipts.id))
      .leftJoin(outsourcingOrders, eq(inventoryTransactions.outsourcingOrderId, outsourcingOrders.id))
      .leftJoin(receiptOutsourcingOrder, eq(linkedOutsourcingOrderId, receiptOutsourcingOrder.id))
      .leftJoin(outsourcingSupplier, eq(receiptOutsourcingOrder.supplierId, outsourcingSupplier.id))
      .leftJoin(maintenanceOrders, eq(inventoryTransactions.maintenanceOrderId, maintenanceOrders.id))
      .leftJoin(productionPlanItems, eq(inventoryTransactions.productionPlanItemId, productionPlanItems.id))
      .leftJoin(productionPlanBatches, eq(productionPlanItems.batchId, productionPlanBatches.id))
      .leftJoin(productionPlans, eq(productionPlanBatches.planId, productionPlans.id))
      .leftJoin(contracts, eq(inventoryTransactions.contractId, contracts.id))
      .where(eq(inventoryTransactionItems.materialCode, materialCode))
      .orderBy(asc(inventoryTransactions.createdAt), asc(inventoryTransactions.code), asc(inventoryTransactionItems.id));

    const [materialWithConversions] = await this.attachUnitConversions([{ ...material, materialCode: material.code }]);
    const baseUnit = material.unitOfMeasurement as MaterialUnit;
    const conversions = materialWithConversions.unitConversions.map((row) => ({
      unit: row.unit as MaterialUnit,
      conversionFactorToBase: row.conversionFactorToBase,
    }));

    const inventoryLines: StockCardLine[] = lineRows.map((line) => ({
      itemId: line.itemId,
      transactionId: line.transactionId,
      transactionCode: line.transactionCode,
      legacyNumber: line.legacyNumber,
      transactionType: line.transactionType as InventoryTransactionType,
      date: new Date(line.date),
      notes: line.notes,
      source: this.resolveInventorySource(line),
      unitOfMeasurementSelected: line.unitOfMeasurementSelected as MaterialUnit,
      quantity: Number(line.quantity),
    }));

    const lines = includeLegacyIssuePermits
      ? this.mergeStockCardLines(inventoryLines, await this.getLegacyIssuePermitStockCardLines(materialCode))
      : inventoryLines;

    const openingQuantity = Number(material.openingQuantity ?? 0);
    let balance = openingQuantity;
    let openingBalance = openingQuantity;
    let receiptsQuantity = 0;
    let issuesQuantity = 0;
    let returnsQuantity = 0;
    let missingConversionCount = 0;
    let currentQuantity = openingQuantity;

    const entries: StockCardEntry[] = [];

    for (const line of lines) {
      const lineUnit = line.unitOfMeasurementSelected;
      const quantity = line.quantity;
      const transactionType = line.transactionType;
      const canConvert =
        lineUnit != null && quantity != null && this.canConvertEnteredUnitToBase(lineUnit, baseUnit, conversions);
      const signedQuantity =
        canConvert && lineUnit != null && quantity != null
          ? this.roundQuantity(
              this.inventorySign(transactionType) *
                toBaseQuantity(quantity, resolveConversionFactor(lineUnit, baseUnit, conversions)),
            )
          : null;

      if (signedQuantity != null) currentQuantity += signedQuantity;

      const date = line.date;
      if (dateRange.from && date < dateRange.from) {
        if (signedQuantity == null) missingConversionCount += 1;
        else balance += signedQuantity;
        openingBalance = balance;
        continue;
      }
      if (dateRange.to && date > dateRange.to) continue;

      if (signedQuantity == null) {
        missingConversionCount += 1;
      } else {
        balance += signedQuantity;
        if (transactionType === INVENTORY_TRANSACTION_TYPES.RECEIPT) receiptsQuantity += signedQuantity;
        else if (transactionType === INVENTORY_TRANSACTION_TYPES.ISSUE) issuesQuantity -= signedQuantity;
        else if (transactionType === INVENTORY_TRANSACTION_TYPES.RETURN) returnsQuantity += signedQuantity;
      }

      entries.push({
        ...line,
        unitOfMeasurementSelected: lineUnit ?? baseUnit,
        quantity: quantity ?? 0,
        signedQuantity,
        runningBalance: this.roundQuantity(balance),
      });
    }

    const minimumStock = material.minimumStock == null ? null : Number(material.minimumStock);
    currentQuantity = this.roundQuantity(currentQuantity);

    return {
      material: {
        code: material.code,
        legacyCode: material.legacyCode,
        title: material.title,
        materialType: material.materialType,
        unitOfMeasurement: baseUnit,
        unitConversions: materialWithConversions.unitConversions,
        mainCategoryId: material.mainCategoryId,
        mainCategoryTitle: material.mainCategoryTitle,
        subCategoryId: material.subCategoryId,
        subCategoryTitle: material.subCategoryTitle,
        openingQuantity,
        minimumStock,
        currentQuantity,
        stockStatus: this.deriveStockStatus(currentQuantity, minimumStock),
      },
      summary: {
        openingBalance: this.roundQuantity(openingBalance),
        receiptsQuantity: this.roundQuantity(receiptsQuantity),
        issuesQuantity: this.roundQuantity(issuesQuantity),
        returnsQuantity: this.roundQuantity(returnsQuantity),
        closingBalance: this.roundQuantity(balance),
        lineCount: entries.length,
        missingConversionCount,
      },
      entries,
    };
  }

  /** Non-cancelled legacy issue permit lines for one material, shaped as issue stock card lines. */
  private async getLegacyIssuePermitStockCardLines(materialCode: string): Promise<StockCardLine[]> {
    const rows = await this.db
      .select({
        itemId: legacyIssuePermitItems.id,
        issuePermitId: legacyIssuePermits.id,
        issuePermitNumber: legacyIssuePermits.issuePermitNumber,
        isSst: legacyIssuePermits.isSst,
        date: legacyIssuePermits.date,
        permitType: legacyIssuePermits.permitType,
        issueOrderNumber: legacyIssuePermits.issueOrderNumber,
        contractNumber: legacyIssuePermits.contractNumber,
        maintenanceOrderNumber: legacyIssuePermits.maintenanceOrderNumber,
        maintenanceOrderType: legacyIssuePermits.maintenanceOrderType,
        productionSubDepartment: legacyIssuePermits.productionSubDepartment,
        customerName: customers.name,
        hasMultipleCustomers: legacyIssuePermits.hasMultipleCustomers,
        permitNotes: legacyIssuePermits.notes,
        itemNotes: legacyIssuePermitItems.notes,
        unitOfMeasurementSelected: legacyIssuePermitItems.unitOfMeasurementSelected,
        quantity: legacyIssuePermitItems.quantity,
      })
      .from(legacyIssuePermitItems)
      .innerJoin(legacyIssuePermits, eq(legacyIssuePermitItems.issuePermitId, legacyIssuePermits.id))
      .leftJoin(customers, eq(legacyIssuePermits.customerId, customers.id))
      .where(and(eq(legacyIssuePermitItems.materialCode, materialCode), eq(legacyIssuePermits.isCancelled, false)))
      .orderBy(
        asc(legacyIssuePermits.date),
        asc(legacyIssuePermits.issuePermitNumber),
        asc(legacyIssuePermitItems.sequenceOrder),
        asc(legacyIssuePermitItems.id),
      );

    return rows.map((row) => ({
      itemId: row.itemId,
      transactionId: row.issuePermitId,
      transactionCode: row.issuePermitNumber,
      legacyNumber: row.issuePermitNumber,
      transactionType: INVENTORY_TRANSACTION_TYPES.ISSUE,
      date: new Date(row.date),
      notes: row.itemNotes?.trim() || row.permitNotes,
      source: {
        kind: INVENTORY_SOURCE_KINDS.LEGACY_ISSUE_PERMIT,
        id: row.issuePermitId,
        code: row.issuePermitNumber,
        order: null,
        legacyIssuePermit: {
          issuePermitNumber: row.issuePermitNumber,
          isSst: row.isSst,
          permitType: row.permitType,
          issueOrderNumber: row.issueOrderNumber,
          contractNumber: row.contractNumber,
          maintenanceOrderNumber: row.maintenanceOrderNumber,
          maintenanceOrderType: row.maintenanceOrderType,
          productionSubDepartment: row.productionSubDepartment,
          customerName: row.customerName,
          hasMultipleCustomers: row.hasMultipleCustomers,
        },
      },
      unitOfMeasurementSelected: row.unitOfMeasurementSelected,
      quantity: row.quantity == null ? null : Number(row.quantity),
    }));
  }

  /** Chronological merge of two already-sorted line lists; inventory transactions win on equal dates. */
  private mergeStockCardLines(inventoryLines: StockCardLine[], legacyLines: StockCardLine[]): StockCardLine[] {
    const merged: StockCardLine[] = [];
    let inventoryIndex = 0;
    let legacyIndex = 0;
    while (inventoryIndex < inventoryLines.length && legacyIndex < legacyLines.length) {
      const inventoryLine = inventoryLines[inventoryIndex];
      const legacyLine = legacyLines[legacyIndex];
      if (legacyLine.date.getTime() < inventoryLine.date.getTime()) {
        merged.push(legacyLine);
        legacyIndex += 1;
      } else {
        merged.push(inventoryLine);
        inventoryIndex += 1;
      }
    }
    while (inventoryIndex < inventoryLines.length) merged.push(inventoryLines[inventoryIndex++]);
    while (legacyIndex < legacyLines.length) merged.push(legacyLines[legacyIndex++]);
    return merged;
  }

  public async getLegacyIssuePermitSummary(params: { from?: string; to?: string }) {
    const dateRange = this.buildDateRange(params.from, params.to);
    const permitConditions: SQL[] = [];
    if (dateRange.from) permitConditions.push(gte(legacyIssuePermits.date, dateRange.from));
    if (dateRange.to) permitConditions.push(lte(legacyIssuePermits.date, dateRange.to));
    const permitWhere = permitConditions.length > 0 ? and(...permitConditions) : undefined;

    const [
      overview,
      byPermitType,
      byProductionSubDepartment,
      byMaintenanceOrderType,
      byMonth,
      topCustomers,
      topCreators,
      dataQuality,
      headerNotes,
      lineNotes,
      topMaterials,
    ] = await Promise.all([
      this.getLegacyIssuePermitOverview(permitWhere),
      this.getLegacyIssuePermitByPermitType(permitWhere),
      this.getLegacyIssuePermitByProductionSubDepartment(permitWhere),
      this.getLegacyIssuePermitByMaintenanceOrderType(permitWhere),
      this.getLegacyIssuePermitByMonth(permitWhere),
      this.getLegacyIssuePermitTopCustomers(permitWhere),
      this.getLegacyIssuePermitTopCreators(permitWhere),
      this.getLegacyIssuePermitDataQuality(permitWhere),
      this.getLegacyIssuePermitHeaderNotes(permitWhere),
      this.getLegacyIssuePermitLineNotes(permitWhere),
      this.getLegacyIssuePermitTopMaterials(permitWhere),
    ]);

    return {
      overview,
      byPermitType,
      byProductionSubDepartment,
      byMaintenanceOrderType,
      byMonth,
      topMaterials,
      topCustomers,
      topCreators,
      dataQuality,
      headerNotes,
      lineNotes,
    };
  }

  private async getLegacyIssuePermitOverview(permitWhere: SQL | undefined) {
    const [permitRow] = await this.db
      .select({
        permitCount: count(),
        activePermitCount: sql<number>`count(*) filter (where ${legacyIssuePermits.isCancelled} = false)`,
        cancelledPermitCount: sql<number>`count(*) filter (where ${legacyIssuePermits.isCancelled} = true)`,
        permitsWithIssueOrder: sql<number>`count(*) filter (where ${legacyIssuePermits.issueOrderNumber} is not null)`,
        multipleCustomerPermitCount: sql<number>`count(*) filter (where ${legacyIssuePermits.hasMultipleCustomers} = true)`,
        distinctCustomerCount: sql<number>`count(distinct ${legacyIssuePermits.customerId})`,
        distinctCreatorCount: sql<number>`count(distinct ${legacyIssuePermits.creatorId})`,
        headerNoteCount: sql<number>`count(*) filter (
          where ${legacyIssuePermits.notes} is not null and btrim(${legacyIssuePermits.notes}) <> ''
        )`,
        minDate: sql<Date | null>`min(${legacyIssuePermits.date})`,
        maxDate: sql<Date | null>`max(${legacyIssuePermits.date})`,
      })
      .from(legacyIssuePermits)
      .where(permitWhere);

    const itemJoinWhere = permitWhere
      ? and(eq(legacyIssuePermitItems.issuePermitId, legacyIssuePermits.id), permitWhere)
      : eq(legacyIssuePermitItems.issuePermitId, legacyIssuePermits.id);

    const [itemRow] = await this.db
      .select({
        itemCount: count(),
        materialLineCount: sql<number>`count(*) filter (where ${legacyIssuePermitItems.materialCode} is not null)`,
        noteOnlyLineCount: sql<number>`count(*) filter (where ${legacyIssuePermitItems.materialCode} is null)`,
        lineNoteCount: sql<number>`count(*) filter (
          where ${legacyIssuePermitItems.notes} is not null and btrim(${legacyIssuePermitItems.notes}) <> ''
        )`,
        distinctMaterialCount: sql<number>`count(distinct ${legacyIssuePermitItems.materialCode})`,
      })
      .from(legacyIssuePermitItems)
      .innerJoin(legacyIssuePermits, eq(legacyIssuePermitItems.issuePermitId, legacyIssuePermits.id))
      .where(itemJoinWhere);

    const emptyPermitConditions: SQL[] = [
      sql`not exists (
        select 1 from ${legacyIssuePermitItems}
        where ${legacyIssuePermitItems.issuePermitId} = ${legacyIssuePermits.id}
      )`,
    ];
    if (permitWhere) emptyPermitConditions.push(permitWhere);

    const [emptyRow] = await this.db
      .select({ emptyPermitCount: count() })
      .from(legacyIssuePermits)
      .where(and(...emptyPermitConditions));

    return {
      permitCount: Number(permitRow?.permitCount ?? 0),
      activePermitCount: Number(permitRow?.activePermitCount ?? 0),
      cancelledPermitCount: Number(permitRow?.cancelledPermitCount ?? 0),
      itemCount: Number(itemRow?.itemCount ?? 0),
      materialLineCount: Number(itemRow?.materialLineCount ?? 0),
      noteOnlyLineCount: Number(itemRow?.noteOnlyLineCount ?? 0),
      emptyPermitCount: Number(emptyRow?.emptyPermitCount ?? 0),
      permitsWithIssueOrder: Number(permitRow?.permitsWithIssueOrder ?? 0),
      multipleCustomerPermitCount: Number(permitRow?.multipleCustomerPermitCount ?? 0),
      distinctMaterialCount: Number(itemRow?.distinctMaterialCount ?? 0),
      distinctCustomerCount: Number(permitRow?.distinctCustomerCount ?? 0),
      distinctCreatorCount: Number(permitRow?.distinctCreatorCount ?? 0),
      minDate: permitRow?.minDate ?? null,
      maxDate: permitRow?.maxDate ?? null,
      headerNoteCount: Number(permitRow?.headerNoteCount ?? 0),
      lineNoteCount: Number(itemRow?.lineNoteCount ?? 0),
    };
  }

  private async getLegacyIssuePermitByPermitType(permitWhere: SQL | undefined) {
    const rows = await this.db
      .select({
        permitType: legacyIssuePermits.permitType,
        permitCount: count(),
        cancelledCount: sql<number>`count(*) filter (where ${legacyIssuePermits.isCancelled} = true)`,
        headerNoteCount: sql<number>`count(*) filter (
          where ${legacyIssuePermits.notes} is not null and btrim(${legacyIssuePermits.notes}) <> ''
        )`,
      })
      .from(legacyIssuePermits)
      .where(permitWhere)
      .groupBy(legacyIssuePermits.permitType);

    const itemRows = await this.db
      .select({
        permitType: legacyIssuePermits.permitType,
        itemCount: count(),
      })
      .from(legacyIssuePermitItems)
      .innerJoin(legacyIssuePermits, eq(legacyIssuePermitItems.issuePermitId, legacyIssuePermits.id))
      .where(permitWhere)
      .groupBy(legacyIssuePermits.permitType);

    const byKey = new Map(
      rows.map((row) => [
        row.permitType,
        {
          permitCount: Number(row.permitCount),
          cancelledCount: Number(row.cancelledCount),
          headerNoteCount: Number(row.headerNoteCount),
          itemCount: 0,
        },
      ]),
    );
    for (const row of itemRows) {
      const existing = byKey.get(row.permitType) ?? {
        permitCount: 0,
        cancelledCount: 0,
        headerNoteCount: 0,
        itemCount: 0,
      };
      existing.itemCount = Number(row.itemCount);
      byKey.set(row.permitType, existing);
    }

    return LEGACY_ISSUE_PERMIT_TYPE_VALUES.map((permitType) => {
      const row = byKey.get(permitType);
      return {
        permitType,
        permitCount: row?.permitCount ?? 0,
        cancelledCount: row?.cancelledCount ?? 0,
        itemCount: row?.itemCount ?? 0,
        headerNoteCount: row?.headerNoteCount ?? 0,
      };
    });
  }

  private async getLegacyIssuePermitByProductionSubDepartment(permitWhere: SQL | undefined) {
    const rows = await this.db
      .select({
        productionSubDepartment: legacyIssuePermits.productionSubDepartment,
        permitCount: count(),
        cancelledCount: sql<number>`count(*) filter (where ${legacyIssuePermits.isCancelled} = true)`,
        headerNoteCount: sql<number>`count(*) filter (
          where ${legacyIssuePermits.notes} is not null and btrim(${legacyIssuePermits.notes}) <> ''
        )`,
      })
      .from(legacyIssuePermits)
      .where(permitWhere)
      .groupBy(legacyIssuePermits.productionSubDepartment);

    const itemRows = await this.db
      .select({
        productionSubDepartment: legacyIssuePermits.productionSubDepartment,
        itemCount: count(),
      })
      .from(legacyIssuePermitItems)
      .innerJoin(legacyIssuePermits, eq(legacyIssuePermitItems.issuePermitId, legacyIssuePermits.id))
      .where(permitWhere)
      .groupBy(legacyIssuePermits.productionSubDepartment);

    const byKey = new Map<
      string | null,
      { permitCount: number; cancelledCount: number; headerNoteCount: number; itemCount: number }
    >();
    for (const row of rows) {
      byKey.set(row.productionSubDepartment, {
        permitCount: Number(row.permitCount),
        cancelledCount: Number(row.cancelledCount),
        headerNoteCount: Number(row.headerNoteCount),
        itemCount: 0,
      });
    }
    for (const row of itemRows) {
      const existing = byKey.get(row.productionSubDepartment) ?? {
        permitCount: 0,
        cancelledCount: 0,
        headerNoteCount: 0,
        itemCount: 0,
      };
      existing.itemCount = Number(row.itemCount);
      byKey.set(row.productionSubDepartment, existing);
    }

    const known = PRODUCTION_SUB_DEPARTMENT_VALUES.map((productionSubDepartment) => {
      const row = byKey.get(productionSubDepartment);
      return {
        productionSubDepartment,
        permitCount: row?.permitCount ?? 0,
        cancelledCount: row?.cancelledCount ?? 0,
        itemCount: row?.itemCount ?? 0,
        headerNoteCount: row?.headerNoteCount ?? 0,
      };
    });

    const none = byKey.get(null);
    return [
      ...known,
      {
        productionSubDepartment: null,
        permitCount: none?.permitCount ?? 0,
        cancelledCount: none?.cancelledCount ?? 0,
        itemCount: none?.itemCount ?? 0,
        headerNoteCount: none?.headerNoteCount ?? 0,
      },
    ];
  }

  private async getLegacyIssuePermitByMaintenanceOrderType(permitWhere: SQL | undefined) {
    const maintenanceWhere = permitWhere
      ? and(eq(legacyIssuePermits.permitType, LEGACY_ISSUE_PERMIT_TYPES.MAINTENANCE_ORDER), permitWhere)
      : eq(legacyIssuePermits.permitType, LEGACY_ISSUE_PERMIT_TYPES.MAINTENANCE_ORDER);

    const rows = await this.db
      .select({
        maintenanceOrderType: legacyIssuePermits.maintenanceOrderType,
        permitCount: count(),
        cancelledCount: sql<number>`count(*) filter (where ${legacyIssuePermits.isCancelled} = true)`,
        headerNoteCount: sql<number>`count(*) filter (
          where ${legacyIssuePermits.notes} is not null and btrim(${legacyIssuePermits.notes}) <> ''
        )`,
      })
      .from(legacyIssuePermits)
      .where(maintenanceWhere)
      .groupBy(legacyIssuePermits.maintenanceOrderType);

    const itemRows = await this.db
      .select({
        maintenanceOrderType: legacyIssuePermits.maintenanceOrderType,
        itemCount: count(),
      })
      .from(legacyIssuePermitItems)
      .innerJoin(legacyIssuePermits, eq(legacyIssuePermitItems.issuePermitId, legacyIssuePermits.id))
      .where(maintenanceWhere)
      .groupBy(legacyIssuePermits.maintenanceOrderType);

    const byKey = new Map<
      string | null,
      { permitCount: number; cancelledCount: number; headerNoteCount: number; itemCount: number }
    >();
    for (const row of rows) {
      byKey.set(row.maintenanceOrderType, {
        permitCount: Number(row.permitCount),
        cancelledCount: Number(row.cancelledCount),
        headerNoteCount: Number(row.headerNoteCount),
        itemCount: 0,
      });
    }
    for (const row of itemRows) {
      const existing = byKey.get(row.maintenanceOrderType) ?? {
        permitCount: 0,
        cancelledCount: 0,
        headerNoteCount: 0,
        itemCount: 0,
      };
      existing.itemCount = Number(row.itemCount);
      byKey.set(row.maintenanceOrderType, existing);
    }

    const known = LEGACY_ISSUE_PERMIT_MAINTENANCE_ORDER_TYPE_VALUES.map((maintenanceOrderType) => {
      const row = byKey.get(maintenanceOrderType);
      return {
        maintenanceOrderType,
        permitCount: row?.permitCount ?? 0,
        cancelledCount: row?.cancelledCount ?? 0,
        itemCount: row?.itemCount ?? 0,
        headerNoteCount: row?.headerNoteCount ?? 0,
      };
    });

    const none = byKey.get(null);
    return [
      ...known,
      {
        maintenanceOrderType: null,
        permitCount: none?.permitCount ?? 0,
        cancelledCount: none?.cancelledCount ?? 0,
        itemCount: none?.itemCount ?? 0,
        headerNoteCount: none?.headerNoteCount ?? 0,
      },
    ];
  }

  private async getLegacyIssuePermitByMonth(permitWhere: SQL | undefined) {
    const monthExpr = sql<string>`to_char(${legacyIssuePermits.date}, 'YYYY-MM')`;

    const rows = await this.db
      .select({
        month: monthExpr,
        permitCount: count(),
        cancelledCount: sql<number>`count(*) filter (where ${legacyIssuePermits.isCancelled} = true)`,
      })
      .from(legacyIssuePermits)
      .where(permitWhere)
      .groupBy(monthExpr)
      .orderBy(asc(monthExpr));

    const itemRows = await this.db
      .select({
        month: monthExpr,
        itemCount: count(),
      })
      .from(legacyIssuePermitItems)
      .innerJoin(legacyIssuePermits, eq(legacyIssuePermitItems.issuePermitId, legacyIssuePermits.id))
      .where(permitWhere)
      .groupBy(monthExpr);

    const itemByMonth = new Map(itemRows.map((row) => [row.month, Number(row.itemCount)]));

    return rows.map((row) => ({
      month: row.month,
      permitCount: Number(row.permitCount),
      cancelledCount: Number(row.cancelledCount),
      itemCount: itemByMonth.get(row.month) ?? 0,
    }));
  }

  private async getLegacyIssuePermitTopCustomers(permitWhere: SQL | undefined) {
    const where = permitWhere
      ? and(isNotNull(legacyIssuePermits.customerId), permitWhere)
      : isNotNull(legacyIssuePermits.customerId);

    const rows = await this.db
      .select({
        customerId: customers.id,
        customerName: customers.name,
        permitCount: count(),
      })
      .from(legacyIssuePermits)
      .innerJoin(customers, eq(legacyIssuePermits.customerId, customers.id))
      .where(where)
      .groupBy(customers.id, customers.name)
      .orderBy(desc(count()), asc(customers.name))
      .limit(LEGACY_ISSUE_PERMIT_TOP_CUSTOMERS_LIMIT);

    return rows.map((row) => ({
      customerId: row.customerId,
      customerName: row.customerName,
      permitCount: Number(row.permitCount),
    }));
  }

  private async getLegacyIssuePermitTopCreators(permitWhere: SQL | undefined) {
    const rows = await this.db
      .select({
        creatorId: users.id,
        creatorName: users.name,
        permitCount: count(),
      })
      .from(legacyIssuePermits)
      .innerJoin(users, eq(legacyIssuePermits.creatorId, users.id))
      .where(permitWhere)
      .groupBy(users.id, users.name)
      .orderBy(desc(count()), asc(users.name))
      .limit(LEGACY_ISSUE_PERMIT_TOP_CREATORS_LIMIT);

    return rows.map((row) => ({
      creatorId: row.creatorId,
      creatorName: row.creatorName,
      permitCount: Number(row.permitCount),
    }));
  }

  private async getLegacyIssuePermitDataQuality(permitWhere: SQL | undefined) {
    const contractReviewWhere = permitWhere
      ? and(eq(legacyIssuePermits.permitType, LEGACY_ISSUE_PERMIT_TYPES.CONTRACT_REVIEW), permitWhere)
      : eq(legacyIssuePermits.permitType, LEGACY_ISSUE_PERMIT_TYPES.CONTRACT_REVIEW);

    const maintenanceWhere = permitWhere
      ? and(eq(legacyIssuePermits.permitType, LEGACY_ISSUE_PERMIT_TYPES.MAINTENANCE_ORDER), permitWhere)
      : eq(legacyIssuePermits.permitType, LEGACY_ISSUE_PERMIT_TYPES.MAINTENANCE_ORDER);

    const customerScopedWhere = permitWhere
      ? and(
          inArray(legacyIssuePermits.permitType, [
            LEGACY_ISSUE_PERMIT_TYPES.CONTRACT_REVIEW,
            LEGACY_ISSUE_PERMIT_TYPES.MAINTENANCE_ORDER,
          ]),
          permitWhere,
        )
      : inArray(legacyIssuePermits.permitType, [
          LEGACY_ISSUE_PERMIT_TYPES.CONTRACT_REVIEW,
          LEGACY_ISSUE_PERMIT_TYPES.MAINTENANCE_ORDER,
        ]);

    const [
      [contractMissingNumber],
      [maintenanceMissingNumber],
      [maintenanceMissingType],
      [missingCustomer],
      missingConversionCount,
    ] = await Promise.all([
      this.db
        .select({ count: count() })
        .from(legacyIssuePermits)
        .where(and(contractReviewWhere, isNull(legacyIssuePermits.contractNumber))),
      this.db
        .select({ count: count() })
        .from(legacyIssuePermits)
        .where(and(maintenanceWhere, isNull(legacyIssuePermits.maintenanceOrderNumber))),
      this.db
        .select({ count: count() })
        .from(legacyIssuePermits)
        .where(and(maintenanceWhere, isNull(legacyIssuePermits.maintenanceOrderType))),
      this.db
        .select({ count: count() })
        .from(legacyIssuePermits)
        .where(
          and(
            customerScopedWhere,
            isNull(legacyIssuePermits.customerId),
            eq(legacyIssuePermits.hasMultipleCustomers, false),
          ),
        ),
      this.countLegacyIssuePermitMissingConversions(permitWhere),
    ]);

    return [
      {
        code: 'contract_review_missing_contract_number' as const,
        count: Number(contractMissingNumber?.count ?? 0),
        caption: {
          en: 'Contract review permits without a contract number.',
          ar: 'أذونات مراجعة العقود بدون رقم عقد.',
        },
      },
      {
        code: 'maintenance_order_missing_order_number' as const,
        count: Number(maintenanceMissingNumber?.count ?? 0),
        caption: {
          en: 'Maintenance order permits without an order number.',
          ar: 'أذونات أوامر الصيانة بدون رقم أمر.',
        },
      },
      {
        code: 'maintenance_order_missing_order_type' as const,
        count: Number(maintenanceMissingType?.count ?? 0),
        caption: {
          en: 'Maintenance order permits without an order type.',
          ar: 'أذونات أوامر الصيانة بدون نوع أمر.',
        },
      },
      {
        code: 'customer_scoped_missing_customer' as const,
        count: Number(missingCustomer?.count ?? 0),
        caption: {
          en: 'Contract review or maintenance permits with no customer and not marked as multiple customers.',
          ar: 'أذونات مراجعة عقود أو صيانة بدون عميل وغير مميزة بعدة عملاء.',
        },
      },
      {
        code: 'material_lines_missing_conversion' as const,
        count: missingConversionCount,
        caption: {
          en: 'Material lines that cannot convert to the material base unit.',
          ar: 'بنود مواد لا يمكن تحويل كميتها إلى الوحدة الأساسية للمادة.',
        },
      },
    ];
  }

  private async countLegacyIssuePermitMissingConversions(permitWhere: SQL | undefined): Promise<number> {
    const itemWhere = permitWhere
      ? and(isNotNull(legacyIssuePermitItems.materialCode), permitWhere)
      : isNotNull(legacyIssuePermitItems.materialCode);

    const rows = await this.db
      .select({
        materialCode: legacyIssuePermitItems.materialCode,
        unitOfMeasurementSelected: legacyIssuePermitItems.unitOfMeasurementSelected,
        quantity: legacyIssuePermitItems.quantity,
        unitOfMeasurement: materials.unitOfMeasurement,
      })
      .from(legacyIssuePermitItems)
      .innerJoin(legacyIssuePermits, eq(legacyIssuePermitItems.issuePermitId, legacyIssuePermits.id))
      .innerJoin(materials, eq(legacyIssuePermitItems.materialCode, materials.code))
      .where(itemWhere);

    if (rows.length === 0) return 0;

    const withConversions = await this.attachUnitConversions(
      rows.map((row) => ({ ...row, materialCode: row.materialCode! })),
    );

    let missing = 0;
    for (const row of withConversions) {
      const lineUnit = row.unitOfMeasurementSelected as MaterialUnit | null;
      const quantity = row.quantity == null ? null : Number(row.quantity);
      const baseUnit = row.unitOfMeasurement as MaterialUnit;
      const conversions = row.unitConversions.map((c) => ({
        unit: c.unit as MaterialUnit,
        conversionFactorToBase: c.conversionFactorToBase,
      }));
      const canConvert =
        quantity != null && lineUnit != null && this.canConvertEnteredUnitToBase(lineUnit, baseUnit, conversions);
      if (!canConvert) missing += 1;
    }
    return missing;
  }

  private async getLegacyIssuePermitHeaderNotes(permitWhere: SQL | undefined) {
    const where = permitWhere
      ? and(isNotNull(legacyIssuePermits.notes), ne(sql`btrim(${legacyIssuePermits.notes})`, ''), permitWhere)
      : and(isNotNull(legacyIssuePermits.notes), ne(sql`btrim(${legacyIssuePermits.notes})`, ''));

    const rows = await this.db
      .select({
        id: legacyIssuePermits.id,
        issuePermitNumber: legacyIssuePermits.issuePermitNumber,
        isSst: legacyIssuePermits.isSst,
        date: legacyIssuePermits.date,
        permitType: legacyIssuePermits.permitType,
        notes: legacyIssuePermits.notes,
      })
      .from(legacyIssuePermits)
      .where(where)
      .orderBy(desc(legacyIssuePermits.date), desc(legacyIssuePermits.createdAt))
      .limit(LEGACY_ISSUE_PERMIT_NOTES_LIST_LIMIT);

    return rows.map((row) => ({
      id: row.id,
      issuePermitNumber: row.issuePermitNumber,
      isSst: row.isSst,
      date: row.date,
      permitType: row.permitType,
      notes: row.notes!,
    }));
  }

  private async getLegacyIssuePermitLineNotes(permitWhere: SQL | undefined) {
    const where = permitWhere
      ? and(isNotNull(legacyIssuePermitItems.notes), ne(sql`btrim(${legacyIssuePermitItems.notes})`, ''), permitWhere)
      : and(isNotNull(legacyIssuePermitItems.notes), ne(sql`btrim(${legacyIssuePermitItems.notes})`, ''));

    const rows = await this.db
      .select({
        itemId: legacyIssuePermitItems.id,
        issuePermitId: legacyIssuePermits.id,
        issuePermitNumber: legacyIssuePermits.issuePermitNumber,
        isSst: legacyIssuePermits.isSst,
        date: legacyIssuePermits.date,
        materialCode: legacyIssuePermitItems.materialCode,
        notes: legacyIssuePermitItems.notes,
      })
      .from(legacyIssuePermitItems)
      .innerJoin(legacyIssuePermits, eq(legacyIssuePermitItems.issuePermitId, legacyIssuePermits.id))
      .where(where)
      .orderBy(desc(legacyIssuePermits.date), asc(legacyIssuePermitItems.sequenceOrder))
      .limit(LEGACY_ISSUE_PERMIT_NOTES_LIST_LIMIT);

    return rows.map((row) => ({
      itemId: row.itemId,
      issuePermitId: row.issuePermitId,
      issuePermitNumber: row.issuePermitNumber,
      isSst: row.isSst,
      date: row.date,
      materialCode: row.materialCode,
      notes: row.notes!,
    }));
  }

  private async getLegacyIssuePermitTopMaterials(permitWhere: SQL | undefined) {
    const itemWhere = permitWhere
      ? and(isNotNull(legacyIssuePermitItems.materialCode), permitWhere)
      : isNotNull(legacyIssuePermitItems.materialCode);

    const rows = await this.db
      .select({
        materialCode: legacyIssuePermitItems.materialCode,
        materialTitle: materials.title,
        unitOfMeasurement: materials.unitOfMeasurement,
        unitOfMeasurementSelected: legacyIssuePermitItems.unitOfMeasurementSelected,
        quantity: legacyIssuePermitItems.quantity,
        isCancelled: legacyIssuePermits.isCancelled,
      })
      .from(legacyIssuePermitItems)
      .innerJoin(legacyIssuePermits, eq(legacyIssuePermitItems.issuePermitId, legacyIssuePermits.id))
      .innerJoin(materials, eq(legacyIssuePermitItems.materialCode, materials.code))
      .where(itemWhere);

    if (rows.length === 0) return [];

    const withConversions = await this.attachUnitConversions(
      rows.map((row) => ({ ...row, materialCode: row.materialCode! })),
    );

    type Acc = {
      materialCode: string;
      materialTitle: string;
      unitOfMeasurement: MaterialUnit;
      unitConversions: MaterialUnitConversionSummary[];
      lineCount: number;
      issuedQuantityInBase: number;
      cancelledQuantityInBase: number;
      missingConversionCount: number;
    };

    const byCode = new Map<string, Acc>();

    for (const row of withConversions) {
      const baseUnit = row.unitOfMeasurement as MaterialUnit;
      const conversions = row.unitConversions.map((c) => ({
        unit: c.unit as MaterialUnit,
        conversionFactorToBase: c.conversionFactorToBase,
      }));
      const existing = byCode.get(row.materialCode) ?? {
        materialCode: row.materialCode,
        materialTitle: row.materialTitle,
        unitOfMeasurement: baseUnit,
        unitConversions: row.unitConversions,
        lineCount: 0,
        issuedQuantityInBase: 0,
        cancelledQuantityInBase: 0,
        missingConversionCount: 0,
      };

      existing.lineCount += 1;

      const lineUnit = row.unitOfMeasurementSelected as MaterialUnit | null;
      const quantity = row.quantity == null ? null : Number(row.quantity);
      const canConvert =
        quantity != null && lineUnit != null && this.canConvertEnteredUnitToBase(lineUnit, baseUnit, conversions);

      if (!canConvert || quantity == null || lineUnit == null) {
        existing.missingConversionCount += 1;
      } else {
        const quantityInBase = toBaseQuantity(quantity, resolveConversionFactor(lineUnit, baseUnit, conversions));
        if (row.isCancelled) existing.cancelledQuantityInBase += quantityInBase;
        else existing.issuedQuantityInBase += quantityInBase;
      }

      byCode.set(row.materialCode, existing);
    }

    return [...byCode.values()]
      .sort((a, b) => b.lineCount - a.lineCount || a.materialTitle.localeCompare(b.materialTitle))
      .slice(0, LEGACY_ISSUE_PERMIT_TOP_MATERIALS_LIMIT)
      .map((row) => ({
        materialCode: row.materialCode,
        materialTitle: row.materialTitle,
        unitOfMeasurement: row.unitOfMeasurement,
        unitConversions: row.unitConversions,
        lineCount: row.lineCount,
        issuedQuantityInBase: row.issuedQuantityInBase,
        cancelledQuantityInBase: row.cancelledQuantityInBase,
        missingConversionCount: row.missingConversionCount,
      }));
  }

  public async getIssuePermitHistory(params: { materialCode: string; from?: string; to?: string }) {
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
    const conditions: SQL[] = [eq(legacyIssuePermitItems.materialCode, params.materialCode)];
    if (dateRange.from) conditions.push(gte(legacyIssuePermits.date, dateRange.from));
    if (dateRange.to) conditions.push(lte(legacyIssuePermits.date, dateRange.to));

    const creator = alias(users, 'lip_creator');

    const rows = await this.db
      .select({
        issuePermitItemId: legacyIssuePermitItems.id,
        issuePermitId: legacyIssuePermits.id,
        issuePermitNumber: legacyIssuePermits.issuePermitNumber,
        isSst: legacyIssuePermits.isSst,
        date: legacyIssuePermits.date,
        productionSubDepartment: legacyIssuePermits.productionSubDepartment,
        creatorId: legacyIssuePermits.creatorId,
        creatorName: creator.name,
        permitType: legacyIssuePermits.permitType,
        contractNumber: legacyIssuePermits.contractNumber,
        maintenanceOrderNumber: legacyIssuePermits.maintenanceOrderNumber,
        maintenanceOrderType: legacyIssuePermits.maintenanceOrderType,
        hasMultipleCustomers: legacyIssuePermits.hasMultipleCustomers,
        unitOfMeasurementSelected: legacyIssuePermitItems.unitOfMeasurementSelected,
        quantity: legacyIssuePermitItems.quantity,
        isCancelled: legacyIssuePermits.isCancelled,
        notes: legacyIssuePermitItems.notes,
      })
      .from(legacyIssuePermitItems)
      .innerJoin(legacyIssuePermits, eq(legacyIssuePermitItems.issuePermitId, legacyIssuePermits.id))
      .innerJoin(creator, eq(legacyIssuePermits.creatorId, creator.id))
      .where(and(...conditions))
      .orderBy(asc(legacyIssuePermits.date));

    const [materialWithConversions] = await this.attachUnitConversions([{ ...material, materialCode: material.code }]);
    const conversions = materialWithConversions.unitConversions.map((row) => ({
      unit: row.unit as MaterialUnit,
      conversionFactorToBase: row.conversionFactorToBase,
    }));
    const baseUnit = material.unitOfMeasurement as MaterialUnit;

    let issuedQuantity = 0;
    let cancelledQuantity = 0;
    let missingConversionCount = 0;
    const permitIds = new Set<string>();

    const entries = rows.map((row) => {
      permitIds.add(row.issuePermitId);

      const lineUnit = row.unitOfMeasurementSelected as MaterialUnit | null;
      const quantity = row.quantity == null ? null : Number(row.quantity);
      const canConvert =
        quantity != null && lineUnit != null && this.canConvertEnteredUnitToBase(lineUnit, baseUnit, conversions);
      const quantityInBase =
        canConvert && quantity != null && lineUnit != null
          ? toBaseQuantity(quantity, resolveConversionFactor(lineUnit, baseUnit, conversions))
          : null;

      if (quantityInBase == null) {
        missingConversionCount += 1;
      } else if (row.isCancelled) {
        cancelledQuantity += quantityInBase;
      } else {
        issuedQuantity += quantityInBase;
      }

      return {
        issuePermitItemId: row.issuePermitItemId,
        issuePermitId: row.issuePermitId,
        issuePermitNumber: row.issuePermitNumber,
        isSst: row.isSst,
        date: row.date,
        productionSubDepartment: row.productionSubDepartment,
        creatorId: row.creatorId,
        creatorName: row.creatorName,
        permitType: row.permitType,
        contractNumber: row.contractNumber,
        maintenanceOrderNumber: row.maintenanceOrderNumber,
        maintenanceOrderType: row.maintenanceOrderType,
        hasMultipleCustomers: row.hasMultipleCustomers,
        unitOfMeasurementSelected: lineUnit,
        quantity,
        quantityInBase,
        isCancelled: row.isCancelled,
        status: row.isCancelled ? ('cancelled' as const) : ('issued' as const),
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
        lineCount: entries.length,
        permitCount: permitIds.size,
        issuedQuantity,
        cancelledQuantity,
        missingConversionCount,
      },
    };
  }

  // ============================== PRIVATE METHODS ==============================

  private async getOverview(
    where: SQL,
    valueExpr: ReturnType<typeof sql<number>>,
    openingValueExpr: ReturnType<typeof sql<number>>,
    options?: { joinSubs?: boolean },
  ) {
    const selectFields = {
      totalMaterials: count(),
      totalInventoryValue: sql<number>`coalesce(sum(${valueExpr}), 0)`,
      totalOpeningValue: sql<number>`coalesce(sum(${openingValueExpr}), 0)`,
      outOfStockCount: sql<number>`count(*) filter (where coalesce(${materials.quantity}, 0) = 0)`,
      lowStockCount: sql<number>`count(*) filter (
          where ${materials.minimumStock} is not null
          and coalesce(${materials.quantity}, 0) > 0
          and coalesce(${materials.quantity}, 0) <= ${materials.minimumStock}
        )`,
      noMinimumStockCount: sql<number>`count(*) filter (where ${materials.minimumStock} is null)`,
    };

    const [row] = options?.joinSubs
      ? await this.db
          .select(selectFields)
          .from(materials)
          .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
          .where(where)
      : await this.db.select(selectFields).from(materials).where(where);

    const totalInventoryValue = Number(row?.totalInventoryValue ?? 0);
    const totalOpeningValue = Number(row?.totalOpeningValue ?? 0);
    const valueChangeAmount = totalInventoryValue - totalOpeningValue;
    const valueChangePercentage = totalOpeningValue === 0 ? 0 : (valueChangeAmount / totalOpeningValue) * 100;

    return {
      totalMaterials: Number(row?.totalMaterials ?? 0),
      totalInventoryValue,
      totalOpeningValue,
      valueChangeAmount,
      valueChangePercentage,
      outOfStockCount: Number(row?.outOfStockCount ?? 0),
      lowStockCount: Number(row?.lowStockCount ?? 0),
      noMinimumStockCount: Number(row?.noMinimumStockCount ?? 0),
    };
  }

  private async getByMaterialType(where: SQL, valueExpr: ReturnType<typeof sql<number>>, options?: { joinSubs?: boolean }) {
    const selectFields = {
      materialType: materials.materialType,
      count: count(),
      totalQuantity: sql<number>`coalesce(sum(coalesce(${materials.quantity}, 0)), 0)`,
      totalValue: sql<number>`coalesce(sum(${valueExpr}), 0)`,
    };

    const rows = options?.joinSubs
      ? await this.db
          .select(selectFields)
          .from(materials)
          .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
          .where(where)
          .groupBy(materials.materialType)
      : await this.db.select(selectFields).from(materials).where(where).groupBy(materials.materialType);

    const byKey = new Map(rows.map((r) => [r.materialType, r]));

    return MATERIAL_TYPE_VALUES.map((materialType) => {
      const row = byKey.get(materialType);
      return {
        materialType,
        count: Number(row?.count ?? 0),
        totalQuantity: Number(row?.totalQuantity ?? 0),
        totalValue: Number(row?.totalValue ?? 0),
      };
    });
  }

  private async getByMainCategory(where: SQL, valueExpr: ReturnType<typeof sql<number>>) {
    const rows = await this.db
      .select({
        mainCategoryId: materialCategoryMains.id,
        mainCategoryTitle: materialCategoryMains.title,
        count: count(),
        totalValue: sql<number>`coalesce(sum(${valueExpr}), 0)`,
      })
      .from(materials)
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .innerJoin(materialCategoryMains, eq(materialCategorySubs.mainCategoryId, materialCategoryMains.id))
      .where(where)
      .groupBy(materialCategoryMains.id, materialCategoryMains.title)
      .orderBy(desc(sql`coalesce(sum(${valueExpr}), 0)`));

    return rows.map((row) => ({
      mainCategoryId: row.mainCategoryId,
      mainCategoryTitle: row.mainCategoryTitle,
      count: Number(row.count),
      totalValue: Number(row.totalValue),
    }));
  }

  private async getBySubCategory(where: SQL, valueExpr: ReturnType<typeof sql<number>>) {
    const rows = await this.db
      .select({
        subCategoryId: materialCategorySubs.id,
        subCategoryTitle: materialCategorySubs.title,
        count: count(),
        totalValue: sql<number>`coalesce(sum(${valueExpr}), 0)`,
      })
      .from(materials)
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .where(where)
      .groupBy(materialCategorySubs.id, materialCategorySubs.title)
      .orderBy(desc(sql`coalesce(sum(${valueExpr}), 0)`));

    return rows.map((row) => ({
      subCategoryId: row.subCategoryId,
      subCategoryTitle: row.subCategoryTitle,
      count: Number(row.count),
      totalValue: Number(row.totalValue),
    }));
  }

  private async getStockStatus(where: SQL, valueExpr: ReturnType<typeof sql<number>>, options?: { joinSubs?: boolean }) {
    const statusExpr = sql<StockStatus>`
      case
        when coalesce(${materials.quantity}, 0) = 0 then 'out_of_stock'
        when ${materials.minimumStock} is not null
          and coalesce(${materials.quantity}, 0) <= ${materials.minimumStock} then 'low_stock'
        else 'in_stock'
      end
    `;

    const selectFields = {
      status: statusExpr,
      count: count(),
      totalValue: sql<number>`coalesce(sum(${valueExpr}), 0)`,
    };

    const rows = options?.joinSubs
      ? await this.db
          .select(selectFields)
          .from(materials)
          .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
          .where(where)
          .groupBy(statusExpr)
      : await this.db.select(selectFields).from(materials).where(where).groupBy(statusExpr);

    const byKey = new Map(rows.map((r) => [r.status, r]));

    return STOCK_STATUS_VALUES.map((status) => {
      const row = byKey.get(status);
      return {
        status,
        count: Number(row?.count ?? 0),
        totalValue: Number(row?.totalValue ?? 0),
      };
    });
  }

  private async getTopMaterialsByValue(
    where: SQL,
    valueExpr: ReturnType<typeof sql<number>>,
    topLimit: number,
    options?: { joinSubs?: boolean },
  ) {
    const selectFields = {
      code: materials.code,
      title: materials.title,
      unitOfMeasurement: materials.unitOfMeasurement,
      quantity: materials.quantity,
      unitPrice: materials.unitPrice,
      value: valueExpr,
    };

    const rows = options?.joinSubs
      ? await this.db
          .select(selectFields)
          .from(materials)
          .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
          .where(where)
          .orderBy(desc(valueExpr))
          .limit(topLimit)
      : await this.db.select(selectFields).from(materials).where(where).orderBy(desc(valueExpr)).limit(topLimit);

    return rows.map((row) => ({
      code: row.code,
      title: row.title,
      unitOfMeasurement: row.unitOfMeasurement,
      quantity: Number(row.quantity),
      unitPrice: Number(row.unitPrice),
      value: Number(row.value),
    }));
  }

  private async getTopMaterialsByQuantity(
    where: SQL,
    valueExpr: ReturnType<typeof sql<number>>,
    topLimit: number,
    options?: { joinSubs?: boolean },
  ) {
    const quantityExpr = sql<number>`coalesce(${materials.quantity}, 0)`;
    const selectFields = {
      code: materials.code,
      title: materials.title,
      unitOfMeasurement: materials.unitOfMeasurement,
      quantity: materials.quantity,
      unitPrice: materials.unitPrice,
      value: valueExpr,
    };

    const rows = options?.joinSubs
      ? await this.db
          .select(selectFields)
          .from(materials)
          .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
          .where(where)
          .orderBy(desc(quantityExpr), asc(materials.title))
          .limit(topLimit)
      : await this.db
          .select(selectFields)
          .from(materials)
          .where(where)
          .orderBy(desc(quantityExpr), asc(materials.title))
          .limit(topLimit);

    return rows.map((row) => ({
      code: row.code,
      title: row.title,
      unitOfMeasurement: row.unitOfMeasurement,
      quantity: Number(row.quantity),
      unitPrice: Number(row.unitPrice),
      value: Number(row.value),
    }));
  }

  private async getLowStockMaterials(where: SQL, lowStockLimit: number, options?: { joinSubs?: boolean }) {
    const deficitExpr = sql<number>`coalesce(${materials.minimumStock}, 0) - coalesce(${materials.quantity}, 0)`;
    const selectFields = {
      code: materials.code,
      title: materials.title,
      quantity: materials.quantity,
      minimumStock: materials.minimumStock,
      deficit: deficitExpr,
    };
    const lowStockWhere = and(where, isNotNull(materials.minimumStock), lte(materials.quantity, materials.minimumStock));

    const rows = options?.joinSubs
      ? await this.db
          .select(selectFields)
          .from(materials)
          .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
          .where(lowStockWhere)
          .orderBy(desc(deficitExpr), asc(materials.title))
          .limit(lowStockLimit)
      : await this.db
          .select(selectFields)
          .from(materials)
          .where(lowStockWhere)
          .orderBy(desc(deficitExpr), asc(materials.title))
          .limit(lowStockLimit);

    return rows.map((row) => ({
      code: row.code,
      title: row.title,
      quantity: Number(row.quantity),
      minimumStock: Number(row.minimumStock),
      deficit: Number(row.deficit),
    }));
  }

  private buildDateRange(from?: string, to?: string): { from?: Date; to?: Date } {
    return {
      from: from ? new Date(from) : undefined,
      to: to ? new Date(to) : undefined,
    };
  }

  /** Date-only `to` values cover the whole day so same-day movements stay inside the range. */
  private buildInclusiveDateRange(from?: string, to?: string): { from?: Date; to?: Date } {
    const range = this.buildDateRange(from, to);
    if (range.from && Number.isNaN(range.from.getTime())) {
      throw new BadRequestException(translate('Invalid from date.', 'تاريخ البداية غير صالح.'));
    }
    if (range.to && Number.isNaN(range.to.getTime())) {
      throw new BadRequestException(translate('Invalid to date.', 'تاريخ النهاية غير صالح.'));
    }
    if (range.to && to && /^\d{4}-\d{2}-\d{2}$/.test(to.trim())) {
      range.to = new Date(range.to.getTime() + 24 * 60 * 60 * 1000 - 1);
    }
    return range;
  }

  private inventorySign(transactionType: InventoryTransactionType): 1 | -1 {
    return transactionType === INVENTORY_TRANSACTION_TYPES.ISSUE ? -1 : 1;
  }

  private roundQuantity(value: number): number {
    const rounded = Math.round(value * 1e6) / 1e6;
    return Math.abs(rounded) < QUANTITY_EPSILON ? 0 : rounded;
  }

  private deriveStockStatus(quantity: number, minimumStock: number | null): StockStatus {
    if (quantity <= 0) return 'out_of_stock';
    if (minimumStock != null && quantity <= minimumStock) return 'low_stock';
    return 'in_stock';
  }

  private resolveInventorySource(line: {
    materialPurchaseReceiptId: string | null;
    materialPurchaseReceiptCode: string | null;
    materialPurchaseOrderId: string | null;
    materialPurchaseOrderCode: string | null;
    materialPurchaseSupplierName: string | null;
    materialPurchaseInvoiceNumbers: (string | null)[] | null;
    outsourcingReceiptId: string | null;
    outsourcingReceiptCode: string | null;
    outsourcingOrderId: string | null;
    outsourcingOrderCode: string | null;
    linkedOutsourcingOrderId: string | null;
    linkedOutsourcingOrderCode: string | null;
    outsourcingSupplierName: string | null;
    outsourcingInvoiceNumbers: (string | null)[] | null;
    maintenanceOrderId: string | null;
    maintenanceOrderCode: string | null;
    productionPlanItemId: string | null;
    productionPlanId: string | null;
    productionPlanCode: string | null;
    contractId: string | null;
    contractCode: string | null;
  }): InventorySource | null {
    const outsourcingOrder: InventorySourceOrder | null =
      line.linkedOutsourcingOrderId && line.linkedOutsourcingOrderCode
        ? {
            id: line.linkedOutsourcingOrderId,
            code: line.linkedOutsourcingOrderCode,
            supplierName: line.outsourcingSupplierName,
            invoiceNumbers: toInvoiceNumbers(line.outsourcingInvoiceNumbers),
          }
        : null;

    if (line.materialPurchaseReceiptId) {
      return {
        kind: INVENTORY_SOURCE_KINDS.MATERIAL_PURCHASE_RECEIPT,
        id: line.materialPurchaseReceiptId,
        code: line.materialPurchaseReceiptCode,
        order:
          line.materialPurchaseOrderId && line.materialPurchaseOrderCode
            ? {
                id: line.materialPurchaseOrderId,
                code: line.materialPurchaseOrderCode,
                supplierName: line.materialPurchaseSupplierName,
                invoiceNumbers: toInvoiceNumbers(line.materialPurchaseInvoiceNumbers),
              }
            : null,
      };
    }
    if (line.outsourcingReceiptId) {
      return {
        kind: INVENTORY_SOURCE_KINDS.OUTSOURCING_RECEIPT,
        id: line.outsourcingReceiptId,
        code: line.outsourcingReceiptCode,
        order: outsourcingOrder,
      };
    }
    if (line.outsourcingOrderId) {
      return {
        kind: INVENTORY_SOURCE_KINDS.OUTSOURCING_ORDER,
        id: line.outsourcingOrderId,
        code: line.outsourcingOrderCode,
        order: outsourcingOrder,
      };
    }
    if (line.maintenanceOrderId) {
      return {
        kind: INVENTORY_SOURCE_KINDS.MAINTENANCE_ORDER,
        id: line.maintenanceOrderId,
        code: line.maintenanceOrderCode,
        order: null,
      };
    }
    if (line.productionPlanItemId && line.productionPlanId) {
      return {
        kind: INVENTORY_SOURCE_KINDS.PRODUCTION_PLAN,
        id: line.productionPlanId,
        code: line.productionPlanCode,
        order: null,
      };
    }
    if (line.contractId) {
      return { kind: INVENTORY_SOURCE_KINDS.CONTRACT, id: line.contractId, code: line.contractCode, order: null };
    }
    return null;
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
        unit: conversion.unit as MaterialUnit,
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
