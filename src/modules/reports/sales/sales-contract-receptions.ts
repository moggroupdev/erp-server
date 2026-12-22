import { and, asc, eq, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { DrizzleDB } from 'src/database/database.constants';
import {
  contractItems,
  contracts,
  customerReceptionItems,
  customerReceptionMaterialItems,
  customerReturnItems,
  customerReturnMaterialItems,
  customers,
  materialCategoryMains,
  materialCategorySubs,
  materialUnitConversions,
  materials,
  productCategoryMains,
  productCategorySubs,
  productUnits,
  products,
} from 'src/database/schema';
import { LINE_ITEM_TYPES, MATERIAL_TYPES, MATERIAL_UNITS } from 'src/utils/constants';
import { resolveConversionFactor, toBaseQuantity } from 'src/utils/helpers/unit-conversion';
import type { MaterialUnit } from 'src/utils/types';

export type SalesContractReceptionQtyPart = {
  unit: MaterialUnit;
  quantity: number;
};

export type SalesContractReceptionQty = {
  quantity: number | null;
  unit: MaterialUnit | null;
  parts: SalesContractReceptionQtyPart[] | null;
};

export type SalesContractReceptionColumn = {
  id: string;
  title: string;
  legacyCode: string;
};

type LineKind = 'product' | 'supplied_product' | 'material';

type QualifyingLine = {
  id: string;
  contractId: string;
  kind: LineKind;
  quantity: number;
  unit: MaterialUnit;
  categoryId: string;
  categoryTitle: string;
  categoryLegacyCode: string;
  materialCode: string | null;
  baseUnit: MaterialUnit | null;
};

type ContractRow = {
  id: string;
  code: string;
  legacyNumber: string | null;
  legacyWorkOrderNumber: string | null;
  createdAt: Date;
  startedAt: Date | null;
  deliveryTime: Date | null;
  cancelledAt: Date | null;
  customerId: string;
  customerName: string;
};

const EMPTY_COUNT_QTY: SalesContractReceptionQty = {
  quantity: 0,
  unit: MATERIAL_UNITS.COUNT,
  parts: null,
};

function toQty(partsByUnit: Map<MaterialUnit, number>): SalesContractReceptionQty {
  const parts = [...partsByUnit.entries()]
    .filter(([, quantity]) => quantity !== 0)
    .map(([unit, quantity]) => ({ unit, quantity }))
    .sort((a, b) => a.unit.localeCompare(b.unit));

  if (parts.length === 0) return { ...EMPTY_COUNT_QTY };
  if (parts.length === 1) {
    return { quantity: parts[0].quantity, unit: parts[0].unit, parts: null };
  }
  return { quantity: null, unit: null, parts };
}

function addQty(target: Map<MaterialUnit, number>, unit: MaterialUnit, quantity: number) {
  if (quantity === 0) return;
  target.set(unit, (target.get(unit) ?? 0) + quantity);
}

function countOnly(partsByUnit: Map<MaterialUnit, number>): SalesContractReceptionQty {
  return {
    quantity: partsByUnit.get(MATERIAL_UNITS.COUNT) ?? 0,
    unit: MATERIAL_UNITS.COUNT,
    parts: null,
  };
}

function addQtyMaps(target: Map<MaterialUnit, number>, source: Map<MaterialUnit, number>) {
  for (const [unit, quantity] of source) addQty(target, unit, quantity);
}

function reviewNumber(row: { legacyNumber: string | null; code: string }) {
  return row.legacyNumber?.trim() || row.code;
}

function qualifyingLineCondition(): SQL {
  return or(
    and(isNull(contracts.cancelledAt), isNull(contractItems.cancelledAt)),
    and(isNotNull(contracts.cancelledAt), eq(contractItems.cancelledAt, contracts.cancelledAt)),
  )!;
}

export async function getSalesContractReceptionsReport(db: DrizzleDB, contractsWhere: SQL | undefined) {
  const contractRows = await db
    .select({
      id: contracts.id,
      code: contracts.code,
      legacyNumber: contracts.legacyNumber,
      legacyWorkOrderNumber: contracts.legacyWorkOrderNumber,
      createdAt: contracts.createdAt,
      startedAt: contracts.startedAt,
      deliveryTime: contracts.deliveryTime,
      cancelledAt: contracts.cancelledAt,
      customerId: customers.id,
      customerName: customers.name,
    })
    .from(contracts)
    .innerJoin(customers, eq(contracts.customerId, customers.id))
    .where(contractsWhere)
    .orderBy(asc(contracts.createdAt), asc(sql`coalesce(${contracts.legacyNumber}, ${contracts.code})`));

  const empty = {
    columns: {
      products: [] as SalesContractReceptionColumn[],
      suppliedProducts: [] as SalesContractReceptionColumn[],
      materials: [] as SalesContractReceptionColumn[],
    },
    rows: [] as ReturnType<typeof buildRow>[],
    totals: emptyTotals(),
  };

  if (contractRows.length === 0) return empty;

  const contractIds = contractRows.map((row) => row.id);
  const lineRows = await db
    .select({
      id: contractItems.id,
      contractId: contractItems.contractId,
      itemType: contractItems.itemType,
      quantity: contractItems.quantity,
      unitOfMeasurementSelected: contractItems.unitOfMeasurementSelected,
      materialCode: contractItems.materialCode,
      materialType: materials.materialType,
      materialBaseUnit: materials.unitOfMeasurement,
      productMainId: productCategoryMains.id,
      productMainTitle: productCategoryMains.title,
      productMainLegacyCode: productCategoryMains.legacyCode,
      materialSubId: materialCategorySubs.id,
      materialSubTitle: materialCategorySubs.title,
      materialSubLegacyCode: materialCategorySubs.legacyCode,
      materialMainId: materialCategoryMains.id,
      materialMainTitle: materialCategoryMains.title,
      materialMainLegacyCode: materialCategoryMains.legacyCode,
    })
    .from(contractItems)
    .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
    .leftJoin(products, eq(contractItems.productCode, products.code))
    .leftJoin(productCategorySubs, eq(products.subCategoryId, productCategorySubs.id))
    .leftJoin(productCategoryMains, eq(productCategorySubs.mainCategoryId, productCategoryMains.id))
    .leftJoin(materials, eq(contractItems.materialCode, materials.code))
    .leftJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
    .leftJoin(materialCategoryMains, eq(materialCategorySubs.mainCategoryId, materialCategoryMains.id))
    .where(and(inArray(contractItems.contractId, contractIds), qualifyingLineCondition()));

  const lines: QualifyingLine[] = [];
  for (const row of lineRows) {
    if (row.itemType === LINE_ITEM_TYPES.PRODUCT && row.productMainId && row.productMainTitle && row.productMainLegacyCode) {
      lines.push({
        id: row.id,
        contractId: row.contractId,
        kind: 'product',
        quantity: Number(row.quantity),
        unit: MATERIAL_UNITS.COUNT,
        categoryId: row.productMainId,
        categoryTitle: row.productMainTitle,
        categoryLegacyCode: row.productMainLegacyCode,
        materialCode: null,
        baseUnit: null,
      });
      continue;
    }

    if (row.itemType !== LINE_ITEM_TYPES.MATERIAL || !row.materialCode || !row.unitOfMeasurementSelected) continue;

    const isSupplied = row.materialType === MATERIAL_TYPES.SUPPLIED_PRODUCTS;
    const categoryId = isSupplied ? row.materialSubId : row.materialMainId;
    const categoryTitle = isSupplied ? row.materialSubTitle : row.materialMainTitle;
    const categoryLegacyCode = isSupplied ? row.materialSubLegacyCode : row.materialMainLegacyCode;
    if (!categoryId || !categoryTitle || !categoryLegacyCode) continue;

    lines.push({
      id: row.id,
      contractId: row.contractId,
      kind: isSupplied ? 'supplied_product' : 'material',
      quantity: Number(row.quantity),
      unit: row.unitOfMeasurementSelected as MaterialUnit,
      categoryId,
      categoryTitle,
      categoryLegacyCode,
      materialCode: row.materialCode,
      baseUnit: (row.materialBaseUnit as MaterialUnit | null) ?? null,
    });
  }

  const productLineIds = lines.filter((line) => line.kind === 'product').map((line) => line.id);
  const materialLineIds = lines.filter((line) => line.kind !== 'product').map((line) => line.id);
  const materialCodes = [...new Set(lines.map((line) => line.materialCode).filter((code): code is string => Boolean(code)))];

  type ReceivedProductRow = { contractItemId: string; receivedCount: number };
  type ReceptionMaterialRow = {
    id: string;
    contractItemId: string;
    quantity: string;
    unitOfMeasurementSelected: MaterialUnit;
  };
  type ConversionRow = { materialCode: string; unit: MaterialUnit; conversionFactorToBase: string };

  const [receivedProductRows, receptionMaterialRows, conversionRows] = (await Promise.all([
    productLineIds.length === 0
      ? Promise.resolve([] as { contractItemId: string; receivedCount: number }[])
      : db
          .select({
            contractItemId: productUnits.contractItemId,
            receivedCount: sql<number>`count(*)`,
          })
          .from(customerReceptionItems)
          .innerJoin(productUnits, eq(customerReceptionItems.productUnitId, productUnits.id))
          .leftJoin(customerReturnItems, eq(customerReturnItems.customerReceptionItemId, customerReceptionItems.id))
          .where(and(inArray(productUnits.contractItemId, productLineIds), isNull(customerReturnItems.id)))
          .groupBy(productUnits.contractItemId),
    materialLineIds.length === 0
      ? Promise.resolve(
          [] as {
            id: string;
            contractItemId: string;
            quantity: string;
            unitOfMeasurementSelected: MaterialUnit;
          }[],
        )
      : db
          .select({
            id: customerReceptionMaterialItems.id,
            contractItemId: customerReceptionMaterialItems.contractItemId,
            quantity: customerReceptionMaterialItems.quantity,
            unitOfMeasurementSelected: customerReceptionMaterialItems.unitOfMeasurementSelected,
          })
          .from(customerReceptionMaterialItems)
          .where(inArray(customerReceptionMaterialItems.contractItemId, materialLineIds)),
    materialCodes.length === 0
      ? Promise.resolve([] as { materialCode: string; unit: MaterialUnit; conversionFactorToBase: string }[])
      : db
          .select({
            materialCode: materialUnitConversions.materialCode,
            unit: materialUnitConversions.unit,
            conversionFactorToBase: materialUnitConversions.conversionFactorToBase,
          })
          .from(materialUnitConversions)
          .where(inArray(materialUnitConversions.materialCode, materialCodes)),
  ])) as [ReceivedProductRow[], ReceptionMaterialRow[], ConversionRow[]];

  const receptionMaterialIds = receptionMaterialRows.map((row) => row.id);
  const returnMaterialRows =
    receptionMaterialIds.length === 0
      ? []
      : await db
          .select({
            customerReceptionMaterialItemId: customerReturnMaterialItems.customerReceptionMaterialItemId,
            quantity: customerReturnMaterialItems.quantity,
            unitOfMeasurementSelected: customerReturnMaterialItems.unitOfMeasurementSelected,
          })
          .from(customerReturnMaterialItems)
          .where(inArray(customerReturnMaterialItems.customerReceptionMaterialItemId, receptionMaterialIds));

  const receivedByLineId = new Map<string, number>();
  for (const row of receivedProductRows) {
    receivedByLineId.set(row.contractItemId, Number(row.receivedCount));
  }

  const conversionsByCode = new Map<string, { unit: MaterialUnit; conversionFactorToBase: number }[]>();
  for (const row of conversionRows) {
    const list = conversionsByCode.get(row.materialCode) ?? [];
    list.push({ unit: row.unit as MaterialUnit, conversionFactorToBase: Number(row.conversionFactorToBase) });
    conversionsByCode.set(row.materialCode, list);
  }

  const lineById = new Map(lines.map((line) => [line.id, line]));
  const receptionMaterialById = new Map(receptionMaterialRows.map((row) => [row.id, row]));
  const receivedBaseByLineId = new Map<string, number>();
  for (const row of receptionMaterialRows) {
    const line = lineById.get(row.contractItemId);
    if (!line?.baseUnit) continue;
    const factor = resolveConversionFactor(
      row.unitOfMeasurementSelected,
      line.baseUnit,
      conversionsByCode.get(line.materialCode ?? '') ?? [],
    );
    receivedBaseByLineId.set(
      row.contractItemId,
      (receivedBaseByLineId.get(row.contractItemId) ?? 0) + toBaseQuantity(Number(row.quantity), factor),
    );
  }

  for (const row of returnMaterialRows) {
    const receptionRow = receptionMaterialById.get(row.customerReceptionMaterialItemId);
    if (!receptionRow) continue;
    const line = lineById.get(receptionRow.contractItemId);
    if (!line?.baseUnit) continue;
    const factor = resolveConversionFactor(
      row.unitOfMeasurementSelected,
      line.baseUnit,
      conversionsByCode.get(line.materialCode ?? '') ?? [],
    );
    receivedBaseByLineId.set(
      receptionRow.contractItemId,
      (receivedBaseByLineId.get(receptionRow.contractItemId) ?? 0) - toBaseQuantity(Number(row.quantity), factor),
    );
  }

  for (const line of lines) {
    if (line.kind === 'product' || !line.baseUnit) continue;
    const lineFactor = resolveConversionFactor(line.unit, line.baseUnit, conversionsByCode.get(line.materialCode ?? '') ?? []);
    const receivedBase = Math.max(0, receivedBaseByLineId.get(line.id) ?? 0);
    receivedByLineId.set(line.id, lineFactor === 0 ? receivedBase : receivedBase / lineFactor);
  }

  const columns = {
    products: collectColumns(lines, 'product'),
    suppliedProducts: collectColumns(lines, 'supplied_product'),
    materials: collectColumns(lines, 'material'),
  };

  const linesByContract = new Map<string, QualifyingLine[]>();
  for (const line of lines) {
    const list = linesByContract.get(line.contractId) ?? [];
    list.push(line);
    linesByContract.set(line.contractId, list);
  }

  const rows = contractRows.map((contract) =>
    buildRow(contract, linesByContract.get(contract.id) ?? [], receivedByLineId, columns),
  );

  return {
    columns,
    rows,
    totals: buildTotals(rows.filter((row) => row.cancelledAt == null), columns),
  };
}

function collectColumns(lines: QualifyingLine[], kind: LineKind): SalesContractReceptionColumn[] {
  const byId = new Map<string, SalesContractReceptionColumn>();
  for (const line of lines) {
    if (line.kind !== kind || line.quantity === 0) continue;
    if (!byId.has(line.categoryId)) {
      byId.set(line.categoryId, {
        id: line.categoryId,
        title: line.categoryTitle,
        legacyCode: line.categoryLegacyCode,
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.legacyCode.localeCompare(b.legacyCode) || a.title.localeCompare(b.title));
}

function emptyGroup() {
  return {
    categories: {} as Record<string, SalesContractReceptionQty>,
    orderedParts: new Map<MaterialUnit, number>(),
    receivedParts: new Map<MaterialUnit, number>(),
  };
}

function buildRow(
  contract: ContractRow,
  lines: QualifyingLine[],
  receivedByLineId: Map<string, number>,
  columns: {
    products: SalesContractReceptionColumn[];
    suppliedProducts: SalesContractReceptionColumn[];
    materials: SalesContractReceptionColumn[];
  },
) {
  const products = emptyGroup();
  const suppliedProducts = emptyGroup();
  const materials = emptyGroup();

  const groupFor = (kind: LineKind) =>
    kind === 'product' ? products : kind === 'supplied_product' ? suppliedProducts : materials;

  const categoryParts = {
    product: new Map<string, Map<MaterialUnit, number>>(),
    supplied_product: new Map<string, Map<MaterialUnit, number>>(),
    material: new Map<string, Map<MaterialUnit, number>>(),
  };

  for (const line of lines) {
    const group = groupFor(line.kind);
    const parts = categoryParts[line.kind].get(line.categoryId) ?? new Map<MaterialUnit, number>();
    addQty(parts, line.unit, line.quantity);
    categoryParts[line.kind].set(line.categoryId, parts);
    addQty(group.orderedParts, line.unit, line.quantity);
    addQty(group.receivedParts, line.unit, receivedByLineId.get(line.id) ?? 0);
  }

  const toCategoryMap = (kind: LineKind, cols: SalesContractReceptionColumn[]) => {
    const map: Record<string, SalesContractReceptionQty> = {};
    for (const column of cols) {
      map[column.id] = toQty(categoryParts[kind].get(column.id) ?? new Map());
    }
    return map;
  };

  const productOrdered = toQty(products.orderedParts);
  const suppliedOrdered = toQty(suppliedProducts.orderedParts);
  const materialOrdered = toQty(materials.orderedParts);
  const grandOrderedParts = new Map<MaterialUnit, number>();
  addQtyMaps(grandOrderedParts, products.orderedParts);
  addQtyMaps(grandOrderedParts, suppliedProducts.orderedParts);
  addQtyMaps(grandOrderedParts, materials.orderedParts);

  const grandReceivedParts = new Map<MaterialUnit, number>();
  addQtyMaps(grandReceivedParts, products.receivedParts);
  addQtyMaps(grandReceivedParts, suppliedProducts.receivedParts);
  addQtyMaps(grandReceivedParts, materials.receivedParts);

  return {
    id: contract.id,
    code: contract.code,
    reviewNumber: reviewNumber(contract),
    legacyNumber: contract.legacyNumber,
    workOrderNumber: contract.legacyWorkOrderNumber,
    customerId: contract.customerId,
    customerName: contract.customerName,
    createdAt: contract.createdAt,
    startedAt: contract.startedAt,
    deliveryTime: contract.deliveryTime,
    cancelledAt: contract.cancelledAt,
    products: toCategoryMap('product', columns.products),
    productsTotal: productOrdered.quantity == null ? productOrdered : countOnly(products.orderedParts),
    productsReceived: countOnly(products.receivedParts),
    suppliedProducts: toCategoryMap('supplied_product', columns.suppliedProducts),
    suppliedTotal: suppliedOrdered.quantity == null ? suppliedOrdered : countOnly(suppliedProducts.orderedParts),
    suppliedReceived: toQty(suppliedProducts.receivedParts),
    materials: toCategoryMap('material', columns.materials),
    materialsTotal: materialOrdered,
    materialsReceived: toQty(materials.receivedParts),
    grandTotal: countOnly(grandOrderedParts),
    grandReceived: countOnly(grandReceivedParts),
  };
}

function emptyTotals() {
  return {
    products: {} as Record<string, SalesContractReceptionQty>,
    productsTotal: { ...EMPTY_COUNT_QTY },
    productsReceived: { ...EMPTY_COUNT_QTY },
    suppliedProducts: {} as Record<string, SalesContractReceptionQty>,
    suppliedTotal: { ...EMPTY_COUNT_QTY },
    suppliedReceived: { ...EMPTY_COUNT_QTY },
    materials: {} as Record<string, SalesContractReceptionQty>,
    materialsTotal: { ...EMPTY_COUNT_QTY },
    materialsReceived: { ...EMPTY_COUNT_QTY },
    grandTotal: { ...EMPTY_COUNT_QTY },
    grandReceived: { ...EMPTY_COUNT_QTY },
  };
}

function addCellParts(target: Map<MaterialUnit, number>, cell: SalesContractReceptionQty) {
  if (cell.parts) {
    for (const part of cell.parts) addQty(target, part.unit, part.quantity);
    return;
  }
  if (cell.quantity && cell.unit) addQty(target, cell.unit, cell.quantity);
}

function buildTotals(
  rows: ReturnType<typeof buildRow>[],
  columns: {
    products: SalesContractReceptionColumn[];
    suppliedProducts: SalesContractReceptionColumn[];
    materials: SalesContractReceptionColumn[];
  },
) {
  const totals = emptyTotals();
  const productCats = new Map<string, Map<MaterialUnit, number>>();
  const suppliedCats = new Map<string, Map<MaterialUnit, number>>();
  const materialCats = new Map<string, Map<MaterialUnit, number>>();
  const productOrdered = new Map<MaterialUnit, number>();
  const productReceived = new Map<MaterialUnit, number>();
  const suppliedOrdered = new Map<MaterialUnit, number>();
  const suppliedReceived = new Map<MaterialUnit, number>();
  const materialOrdered = new Map<MaterialUnit, number>();
  const materialReceived = new Map<MaterialUnit, number>();
  const grandOrdered = new Map<MaterialUnit, number>();
  const grandReceived = new Map<MaterialUnit, number>();

  const addCategory = (
    store: Map<string, Map<MaterialUnit, number>>,
    cols: SalesContractReceptionColumn[],
    cells: Record<string, SalesContractReceptionQty>,
  ) => {
    for (const column of cols) {
      const parts = store.get(column.id) ?? new Map<MaterialUnit, number>();
      addCellParts(parts, cells[column.id] ?? EMPTY_COUNT_QTY);
      store.set(column.id, parts);
    }
  };

  for (const row of rows) {
    addCategory(productCats, columns.products, row.products);
    addCategory(suppliedCats, columns.suppliedProducts, row.suppliedProducts);
    addCategory(materialCats, columns.materials, row.materials);
    addCellParts(productOrdered, row.productsTotal);
    addCellParts(productReceived, row.productsReceived);
    addCellParts(suppliedOrdered, row.suppliedTotal);
    addCellParts(suppliedReceived, row.suppliedReceived);
    addCellParts(materialOrdered, row.materialsTotal);
    addCellParts(materialReceived, row.materialsReceived);
    addCellParts(grandOrdered, row.grandTotal);
    addCellParts(grandReceived, row.grandReceived);
  }

  for (const column of columns.products) totals.products[column.id] = toQty(productCats.get(column.id) ?? new Map());
  for (const column of columns.suppliedProducts) {
    totals.suppliedProducts[column.id] = toQty(suppliedCats.get(column.id) ?? new Map());
  }
  for (const column of columns.materials) totals.materials[column.id] = toQty(materialCats.get(column.id) ?? new Map());

  totals.productsTotal = countOnly(productOrdered);
  totals.productsReceived = countOnly(productReceived);
  totals.suppliedTotal = countOnly(suppliedOrdered);
  totals.suppliedReceived = toQty(suppliedReceived);
  totals.materialsTotal = toQty(materialOrdered);
  totals.materialsReceived = toQty(materialReceived);
  totals.grandTotal = countOnly(grandOrdered);
  totals.grandReceived = countOnly(grandReceived);
  return totals;
}
