import { MATERIAL_TYPES, MM_SOURCING_TYPES, PRODUCTION_SUB_DEPARTMENTS } from 'src/utils/constants';
import { resolveConversionFactor, toBaseQuantity } from 'src/utils/helpers/unit-conversion';
import { type MaterialType, type MaterialUnit, type MmSourcingType, type ProductionSubDepartment } from 'src/utils/types';

/** Same order as erp-app `compareProductionSubDepartments`. */
const DEPARTMENT_ORDER: ProductionSubDepartment[] = [
  PRODUCTION_SUB_DEPARTMENTS.CUTTING,
  PRODUCTION_SUB_DEPARTMENTS.PUNCH,
  PRODUCTION_SUB_DEPARTMENTS.BENDING,
  PRODUCTION_SUB_DEPARTMENTS.TURNING,
  PRODUCTION_SUB_DEPARTMENTS.SHEET_METAL_NEUTRAL,
  PRODUCTION_SUB_DEPARTMENTS.SHEET_METAL_COLD,
  PRODUCTION_SUB_DEPARTMENTS.SHEET_METAL_HOT,
  PRODUCTION_SUB_DEPARTMENTS.KITCHENS,
  PRODUCTION_SUB_DEPARTMENTS.ELECTRICITY,
  PRODUCTION_SUB_DEPARTMENTS.GAS,
  PRODUCTION_SUB_DEPARTMENTS.INJECTION,
  PRODUCTION_SUB_DEPARTMENTS.REFRIGERATION,
  PRODUCTION_SUB_DEPARTMENTS.PAINTS,
  PRODUCTION_SUB_DEPARTMENTS.BLACKSMITHING,
  PRODUCTION_SUB_DEPARTMENTS.FINISHING,
  PRODUCTION_SUB_DEPARTMENTS.EXTERNAL_INSTALLATIONS,
];

export type BoqMaterialLine = {
  materialCode: string;
  materialTitle: string;
  baseUnit: MaterialUnit;
  quantityRequired: string | number;
  unitOfMeasurementSelected: MaterialUnit | null;
};

export type BoqBomLine = BoqMaterialLine & {
  productDimensionId: string;
  productionSubDepartment: ProductionSubDepartment | null;
  materialType: MaterialType;
  mmSourcingType: MmSourcingType | null;
};

export type BoqLine = {
  materialCode: string;
  materialTitle: string;
  unitOfMeasurement: MaterialUnit;
  quantity: number;
};

type UnitConversion = { unit: MaterialUnit; conversionFactorToBase: number };

/** Internal or external sourcing expands the MM recipe, as on the BOM page. */
export function usesMmRecipe(line: Pick<BoqBomLine, 'materialType' | 'mmSourcingType'>) {
  return (
    line.materialType === MATERIAL_TYPES.MANUFACTURED_MATERIAL &&
    (line.mmSourcingType === MM_SOURCING_TYPES.INTERNALLY_MANUFACTURED ||
      line.mmSourcingType === MM_SOURCING_TYPES.EXTERNALLY_MANUFACTURED)
  );
}

function compareDepartments(a: ProductionSubDepartment | null, b: ProductionSubDepartment | null) {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return DEPARTMENT_ORDER.indexOf(a) - DEPARTMENT_ORDER.indexOf(b);
}

function addLine(target: Map<string, BoqLine>, line: BoqMaterialLine, quantity: number) {
  const existing = target.get(line.materialCode);
  if (existing) {
    existing.quantity += quantity;
    return;
  }
  target.set(line.materialCode, {
    materialCode: line.materialCode,
    materialTitle: line.materialTitle,
    unitOfMeasurement: line.baseUnit,
    quantity,
  });
}

/** Sums BOM requirements in each material's base unit, per department and overall. */
export function aggregateContractBoq({
  quantityByDimension,
  bomLines,
  componentsByMmCode,
  conversionsByCode,
  locale,
}: {
  quantityByDimension: Map<string, number>;
  bomLines: BoqBomLine[];
  componentsByMmCode: Map<string, BoqMaterialLine[]>;
  conversionsByCode: Map<string, UnitConversion[]>;
  locale: string;
}) {
  const toBase = (line: BoqMaterialLine) =>
    toBaseQuantity(
      Number(line.quantityRequired),
      resolveConversionFactor(line.unitOfMeasurementSelected, line.baseUnit, conversionsByCode.get(line.materialCode)),
    );

  const byDepartment = new Map<ProductionSubDepartment | null, Map<string, BoqLine>>();
  const totals = new Map<string, BoqLine>();
  const contributingDimensionIds = new Set<string>();

  const add = (bomLine: BoqBomLine, line: BoqMaterialLine, quantity: number) => {
    const departmentLines = byDepartment.get(bomLine.productionSubDepartment) ?? new Map<string, BoqLine>();
    addLine(departmentLines, line, quantity);
    byDepartment.set(bomLine.productionSubDepartment, departmentLines);
    addLine(totals, line, quantity);
    contributingDimensionIds.add(bomLine.productDimensionId);
  };

  for (const bomLine of bomLines) {
    const required = toBase(bomLine) * (quantityByDimension.get(bomLine.productDimensionId) ?? 0);
    if (required <= 0) continue;

    if (usesMmRecipe(bomLine)) {
      // MM recipe quantities are per one base unit of the manufactured material.
      for (const component of componentsByMmCode.get(bomLine.materialCode) ?? []) {
        add(bomLine, component, toBase(component) * required);
      }
      continue;
    }

    add(bomLine, bomLine, required);
  }

  return {
    groups: [...byDepartment.entries()]
      .sort(([a], [b]) => compareDepartments(a, b))
      .map(([department, lines]) => ({
        department,
        lines: [...lines.values()].sort(
          (a, b) =>
            a.materialTitle.localeCompare(b.materialTitle, locale) || a.materialCode.localeCompare(b.materialCode, locale),
        ),
      })),
    totals: [...totals.values()].sort((a, b) => a.materialCode.localeCompare(b.materialCode, locale)),
    contributingDimensionIds,
  };
}
