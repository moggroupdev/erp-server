import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DRIZZLE, type DrizzleDB } from 'src/database/database.constants';
import {
  contractItems,
  contracts,
  customers,
  materialCategoryMains,
  materialCategorySubs,
  materials,
  materialUnitConversions,
  productCategoryMains,
  productCategorySubs,
  productDimensions,
  productionPlanBatches,
  productionPlanItems,
  productionPlanMaterialItems,
  productionPlans,
  products,
  productUnits,
} from 'src/database/schema';
import {
  LINE_ITEM_TYPES,
  MATERIAL_TYPES,
  MATERIAL_UNITS,
  PRODUCT_SOURCE_TYPES,
} from 'src/utils/constants';
import { resolveConversionFactor, toBaseQuantity } from 'src/utils/helpers/unit-conversion';
import { translate } from 'src/utils/i18n/translate';
import { MaterialUnitValidationService } from 'src/utils/services/material-unit-validation.service';
import { type MaterialUnit, type ProductionSubDepartment, type User } from 'src/utils/types';
import { CancelProductionPlanBatchDto } from './dto/cancel-production-plan-batch.dto';
import { CarryOverProductionPlanBatchDto } from './dto/carry-over-production-plan-batch.dto';
import { CreateProductionPlanBatchDto } from './dto/create-production-plan-batch.dto';
import { UpdateProductionPlanBatchDto } from './dto/update-production-plan-batch.dto';
import { UpdateProductionPlanItemsDto } from './dto/update-production-plan-items.dto';

const QTY_EPSILON = 1e-9;

type Tx = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

type QtyPart = { unit: MaterialUnit; quantity: number };
type QtyCell = { quantity: number | null; unit: MaterialUnit | null; parts: QtyPart[] | null };
type CategoryColumn = { id: string; title: string; legacyCode: string };

type UnitConversion = { unit: MaterialUnit; conversionFactorToBase: number };

function toNumber(value: string | number | null | undefined): number {
  return value == null ? 0 : Number(value);
}

function isOpen(row: { completedAt: Date | null; cancelledAt: Date | null; carriedOverAt: Date | null }) {
  return row.completedAt == null && row.cancelledAt == null && row.carriedOverAt == null;
}

function isClosed(row: { completedAt: Date | null; cancelledAt: Date | null; carriedOverAt: Date | null }) {
  return !isOpen(row);
}

function startOfToday() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

/** Saturday-start week number. Week 1 is the week of the first Saturday of that year. */
function saturdayWeekNumber(date: Date): number {
  const local = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const daysFromSaturday = (local.getDay() + 1) % 7;
  const saturday = new Date(local);
  saturday.setDate(local.getDate() - daysFromSaturday);

  const year = saturday.getFullYear();
  const jan1 = new Date(year, 0, 1);
  const firstSaturdayOffset = (6 - jan1.getDay() + 7) % 7;
  const firstSaturday = new Date(year, 0, 1 + firstSaturdayOffset);
  if (saturday < firstSaturday) {
    return saturdayWeekNumber(new Date(year - 1, 11, 31));
  }
  return Math.floor((saturday.getTime() - firstSaturday.getTime()) / (7 * 24 * 60 * 60 * 1000)) + 1;
}

function toQty(partsByUnit: Map<MaterialUnit, number>): QtyCell {
  const parts = [...partsByUnit.entries()]
    .filter(([, quantity]) => quantity !== 0)
    .map(([unit, quantity]) => ({ unit, quantity }))
    .sort((a, b) => a.unit.localeCompare(b.unit));

  if (parts.length === 0) return { quantity: 0, unit: MATERIAL_UNITS.COUNT, parts: null };
  if (parts.length === 1) return { quantity: parts[0].quantity, unit: parts[0].unit, parts: null };
  return { quantity: null, unit: null, parts };
}

function addQty(target: Map<MaterialUnit, number>, unit: MaterialUnit, quantity: number) {
  if (quantity === 0) return;
  target.set(unit, (target.get(unit) ?? 0) + quantity);
}

function allocatedMaterialQuantity(row: {
  quantity: string | number;
  completedQuantity: string | number | null;
  completedAt: Date | null;
  cancelledAt: Date | null;
  carriedOverAt: Date | null;
}) {
  if (isOpen(row)) return toNumber(row.quantity);
  if (row.cancelledAt && row.completedQuantity == null) return 0;
  return toNumber(row.completedQuantity);
}

@Injectable()
export class ProductionPlansService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly materialUnitValidationService: MaterialUnitValidationService,
  ) {}

  public async getBoard(department: ProductionSubDepartment, user: User) {
    const plan = await this.ensurePlan(department, user);
    const batches = await this.db.query.productionPlanBatches.findMany({
      where: and(eq(productionPlanBatches.planId, plan.id), isNull(productionPlanBatches.cancelledAt)),
      with: {
        contract: {
          columns: { id: true, code: true, legacyNumber: true },
          with: { customer: { columns: { id: true, name: true } } },
        },
        items: true,
        materialItems: true,
      },
      orderBy: [asc(productionPlanBatches.plannedDeliveryDate), asc(productionPlanBatches.createdAt)],
    });

    const remainingBatches = batches.filter((batch) => {
      const children = [...batch.items, ...batch.materialItems];
      return children.some((row) => isOpen(row));
    });

    const unitIds = [...new Set(remainingBatches.flatMap((batch) => batch.items.map((item) => item.productUnitId)))];
    const contractItemIds = [
      ...new Set(remainingBatches.flatMap((batch) => batch.materialItems.map((item) => item.contractItemId))),
    ];

    const unitMeta = await this.loadUnitCategories(unitIds);
    const materialMeta = await this.loadMaterialCategories(contractItemIds);

    const productColumns = new Map<string, CategoryColumn>();
    const materialColumns = new Map<string, CategoryColumn>();

    const today = startOfToday();
    const rows = remainingBatches.map((batch) => {
      const productsByCategory = new Map<string, number>();
      const materialsByCategory = new Map<string, Map<MaterialUnit, number>>();
      let productsTotal = 0;
      const materialsTotalParts = new Map<MaterialUnit, number>();
      let closedCount = 0;
      const itemCount = batch.items.length + batch.materialItems.length;

      for (const item of batch.items) {
        if (isClosed(item)) closedCount += 1;
        if (!isOpen(item)) continue;
        const meta = unitMeta.get(item.productUnitId);
        if (!meta) continue;
        productColumns.set(meta.categoryId, meta.column);
        productsByCategory.set(meta.categoryId, (productsByCategory.get(meta.categoryId) ?? 0) + 1);
        productsTotal += 1;
      }

      for (const item of batch.materialItems) {
        if (isClosed(item)) closedCount += 1;
        if (!isOpen(item)) continue;
        const meta = materialMeta.get(item.contractItemId);
        if (!meta) continue;
        materialColumns.set(meta.categoryId, meta.column);
        const remaining = Math.max(0, toNumber(item.quantity) - toNumber(item.completedQuantity));
        const categoryParts = materialsByCategory.get(meta.categoryId) ?? new Map<MaterialUnit, number>();
        addQty(categoryParts, item.unitOfMeasurementSelected, remaining);
        materialsByCategory.set(meta.categoryId, categoryParts);
        addQty(materialsTotalParts, item.unitOfMeasurementSelected, remaining);
      }

      const products: Record<string, QtyCell> = {};
      for (const [categoryId, quantity] of productsByCategory) {
        products[categoryId] = { quantity, unit: MATERIAL_UNITS.COUNT, parts: null };
      }
      const materialsQty: Record<string, QtyCell> = {};
      for (const [categoryId, parts] of materialsByCategory) {
        materialsQty[categoryId] = toQty(parts);
      }

      const overdue =
        batch.plannedDeliveryDate != null && batch.plannedDeliveryDate < today && [...batch.items, ...batch.materialItems].some(isOpen);

      return {
        id: batch.id,
        batchNumber: batch.batchNumber,
        contractId: batch.contractId,
        reviewNumber: batch.contract.legacyNumber?.trim() || batch.contract.code,
        customerId: batch.contract.customer.id,
        customerName: batch.contract.customer.name,
        plannedDeliveryDate: batch.plannedDeliveryDate,
        weekNumber: batch.plannedDeliveryDate ? saturdayWeekNumber(batch.plannedDeliveryDate) : null,
        deliveredPercent: itemCount === 0 ? 0 : Math.round((closedCount / itemCount) * 100),
        notes: batch.notes,
        currentAction: batch.currentAction,
        overdue,
        products,
        productsTotal: { quantity: productsTotal, unit: MATERIAL_UNITS.COUNT, parts: null } satisfies QtyCell,
        materials: materialsQty,
        materialsTotal: toQty(materialsTotalParts),
        grandTotal: [...batch.items, ...batch.materialItems].filter(isOpen).length,
      };
    });

    return {
      planId: plan.id,
      department,
      columns: {
        products: [...productColumns.values()].sort((a, b) => a.legacyCode.localeCompare(b.legacyCode)),
        materials: [...materialColumns.values()].sort((a, b) => a.legacyCode.localeCompare(b.legacyCode)),
      },
      rows,
    };
  }

  public async getBatch(id: string) {
    const batch = await this.db.query.productionPlanBatches.findFirst({
      where: eq(productionPlanBatches.id, id),
      with: {
        plan: { columns: { id: true, productionSubDepartment: true } },
        contract: {
          columns: { id: true, code: true, legacyNumber: true },
          with: { customer: { columns: { id: true, name: true } } },
        },
        items: true,
        materialItems: true,
      },
    });
    if (!batch) {
      throw new NotFoundException(translate('Production plan batch not found.', 'دفعة خطة الإنتاج غير موجودة.'));
    }

    const unitIds = batch.items.map((item) => item.productUnitId);
    const contractItemIds = batch.materialItems.map((item) => item.contractItemId);
    const unitMeta = await this.loadUnitCategories(unitIds);
    const materialMeta = await this.loadMaterialCategories(contractItemIds);

    const units =
      unitIds.length === 0
        ? []
        : await this.db
            .select({
              id: productUnits.id,
              serialNumber: productUnits.serialNumber,
              productionFinishedAt: productUnits.productionFinishedAt,
              contractItemId: productUnits.contractItemId,
              contractItemTitle: contractItems.title,
              productDimension: {
                length: productDimensions.length,
                depth: productDimensions.depth,
                diameter: productDimensions.diameter,
                height: productDimensions.height,
              },
            })
            .from(productUnits)
            .innerJoin(contractItems, eq(productUnits.contractItemId, contractItems.id))
            .innerJoin(productDimensions, eq(contractItems.productDimensionId, productDimensions.id))
            .where(inArray(productUnits.id, unitIds));
    const unitById = new Map(units.map((unit) => [unit.id, unit]));

    return {
      id: batch.id,
      planId: batch.planId,
      department: batch.plan.productionSubDepartment,
      batchNumber: batch.batchNumber,
      contractId: batch.contractId,
      reviewNumber: batch.contract.legacyNumber?.trim() || batch.contract.code,
      customerId: batch.contract.customer.id,
      customerName: batch.contract.customer.name,
      plannedDeliveryDate: batch.plannedDeliveryDate,
      currentAction: batch.currentAction,
      notes: batch.notes,
      cancelledAt: batch.cancelledAt,
      cancellationReason: batch.cancellationReason,
      items: batch.items.map((item) => {
        const unit = unitById.get(item.productUnitId);
        const meta = unitMeta.get(item.productUnitId);
        return {
          id: item.id,
          productUnitId: item.productUnitId,
          serialNumber: unit?.serialNumber ?? '',
          productionFinishedAt: unit?.productionFinishedAt ?? null,
          contractItemId: unit?.contractItemId ?? '',
          contractItemTitle: unit?.contractItemTitle ?? null,
          productDimension: unit?.productDimension ?? null,
          productTitle: meta?.productTitle ?? '',
          productCode: meta?.productCode ?? '',
          categoryId: meta?.categoryId ?? '',
          categoryTitle: meta?.column.title ?? '',
          categoryLegacyCode: meta?.column.legacyCode ?? '',
          completedAt: item.completedAt,
          cancelledAt: item.cancelledAt,
          carriedOverAt: item.carriedOverAt,
          notes: item.notes,
        };
      }),
      materialItems: batch.materialItems.map((item) => {
        const meta = materialMeta.get(item.contractItemId);
        return {
          id: item.id,
          contractItemId: item.contractItemId,
          contractItemTitle: meta?.contractItemTitle ?? null,
          materialCode: meta?.materialCode ?? '',
          materialTitle: meta?.materialTitle ?? '',
          categoryId: meta?.categoryId ?? '',
          categoryTitle: meta?.column.title ?? '',
          categoryLegacyCode: meta?.column.legacyCode ?? '',
          quantity: toNumber(item.quantity),
          completedQuantity: item.completedQuantity == null ? null : toNumber(item.completedQuantity),
          unitOfMeasurementSelected: item.unitOfMeasurementSelected,
          completedAt: item.completedAt,
          cancelledAt: item.cancelledAt,
          carriedOverAt: item.carriedOverAt,
          notes: item.notes,
        };
      }),
    };
  }

  public async lookupContracts(keyword?: string) {
    const trimmed = keyword?.trim();
    const rows = await this.db
      .select({
        id: contracts.id,
        code: contracts.code,
        legacyNumber: contracts.legacyNumber,
        customerName: customers.name,
      })
      .from(contracts)
      .innerJoin(customers, eq(contracts.customerId, customers.id))
      .where(
        and(
          isNull(contracts.cancelledAt),
          trimmed
            ? or(
                ilike(contracts.code, `%${trimmed}%`),
                ilike(contracts.legacyNumber, `%${trimmed}%`),
                ilike(customers.name, `%${trimmed}%`),
              )
            : undefined,
        ),
      )
      .orderBy(desc(contracts.createdAt))
      .limit(20);

    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      legacyNumber: row.legacyNumber,
      reviewNumber: row.legacyNumber?.trim() || row.code,
      customerName: row.customerName,
    }));
  }

  public async getEligible(department: ProductionSubDepartment, contractId: string, user: User) {
    const contract = await this.requireActiveContract(contractId);
    const plan = await this.ensurePlan(department, user);

    const occupyingUnits = await this.db
      .select({ productUnitId: productionPlanItems.productUnitId })
      .from(productionPlanItems)
      .where(
        and(
          eq(productionPlanItems.planId, plan.id),
          isNull(productionPlanItems.cancelledAt),
          isNull(productionPlanItems.carriedOverAt),
        ),
      );
    const occupyingUnitIds = new Set(occupyingUnits.map((row) => row.productUnitId));

    const unitRows = await this.db
      .select({
        id: productUnits.id,
        serialNumber: productUnits.serialNumber,
        contractItemId: productUnits.contractItemId,
        contractItemTitle: contractItems.title,
        productDimension: {
          length: productDimensions.length,
          depth: productDimensions.depth,
          diameter: productDimensions.diameter,
          height: productDimensions.height,
        },
        productCode: products.code,
        productTitle: products.title,
        sourceType: products.sourceType,
        categoryId: productCategoryMains.id,
        categoryTitle: productCategoryMains.title,
        categoryLegacyCode: productCategoryMains.legacyCode,
      })
      .from(productUnits)
      .innerJoin(contractItems, eq(productUnits.contractItemId, contractItems.id))
      .innerJoin(productDimensions, eq(contractItems.productDimensionId, productDimensions.id))
      .innerJoin(products, eq(contractItems.productCode, products.code))
      .innerJoin(productCategorySubs, eq(products.subCategoryId, productCategorySubs.id))
      .innerJoin(productCategoryMains, eq(productCategorySubs.mainCategoryId, productCategoryMains.id))
      .where(
        and(
          eq(contractItems.contractId, contractId),
          isNull(contractItems.cancelledAt),
          isNull(productUnits.cancelledAt),
          eq(products.sourceType, PRODUCT_SOURCE_TYPES.MANUFACTURED),
        ),
      )
      .orderBy(asc(productUnits.serialNumber));

    const materialLines = await this.loadManufacturedMaterialLines(contractId);
    const allocated = await this.allocatedMaterialByContractItem(plan.id, materialLines.map((line) => line.id));

    return {
      contract: {
        id: contract.id,
        reviewNumber: contract.legacyNumber?.trim() || contract.code,
        customerName: contract.customerName,
      },
      units: unitRows.map((row) => ({
        id: row.id,
        serialNumber: row.serialNumber,
        contractItemId: row.contractItemId,
        contractItemTitle: row.contractItemTitle,
        productDimension: row.productDimension,
        productCode: row.productCode,
        productTitle: row.productTitle,
        categoryId: row.categoryId,
        categoryTitle: row.categoryTitle,
        categoryLegacyCode: row.categoryLegacyCode,
        alreadyPlanned: occupyingUnitIds.has(row.id),
      })),
      materials: materialLines
        .map((line) => {
          const remainingBase = Math.max(0, line.quantityBase - (allocated.get(line.id) ?? 0));
          const remaining = remainingBase / line.lineFactor;
          return {
            contractItemId: line.id,
            contractItemTitle: line.title,
            materialCode: line.materialCode,
            materialTitle: line.materialTitle,
            categoryId: line.categoryId,
            categoryTitle: line.categoryTitle,
            categoryLegacyCode: line.categoryLegacyCode,
            unitOfMeasurementSelected: line.unitOfMeasurementSelected,
            remainingQuantity: remaining,
          };
        })
        .filter((line) => line.remainingQuantity > QTY_EPSILON),
    };
  }

  public async createBatch(dto: CreateProductionPlanBatchDto, user: User) {
    if (dto.unitIds.length === 0 && dto.materialItems.length === 0) {
      throw new BadRequestException(
        translate(
          'A batch must include at least one product unit or manufactured-material line.',
          'يجب أن تتضمن الدفعة وحدة منتج واحدة أو بند مادة مصنّعة واحدًا على الأقل.',
        ),
      );
    }

    const contract = await this.requireActiveContract(dto.contractId);
    const plan = await this.ensurePlan(dto.department, user);

    return await this.db.transaction(async (tx) => {
      await this.assertUnitsEligible(tx, plan.id, dto.contractId, dto.unitIds);
      await this.assertMaterialItemsEligible(tx, plan.id, dto.contractId, dto.materialItems);

      const [maxRow] = await tx
        .select({ maxNumber: sql<number>`coalesce(max(${productionPlanBatches.batchNumber}), 0)` })
        .from(productionPlanBatches)
        .where(and(eq(productionPlanBatches.planId, plan.id), eq(productionPlanBatches.contractId, dto.contractId)));

      const [batch] = await tx
        .insert(productionPlanBatches)
        .values({
          planId: plan.id,
          contractId: dto.contractId,
          batchNumber: Number(maxRow?.maxNumber ?? 0) + 1,
          plannedDeliveryDate: dto.plannedDeliveryDate ? new Date(dto.plannedDeliveryDate) : null,
          currentAction: dto.currentAction,
          notes: dto.notes,
          createdBy: user.id,
        })
        .returning();

      if (dto.unitIds.length > 0) {
        await tx.insert(productionPlanItems).values(
          dto.unitIds.map((productUnitId) => ({
            batchId: batch.id,
            planId: plan.id,
            productUnitId,
          })),
        );
      }

      if (dto.materialItems.length > 0) {
        await tx.insert(productionPlanMaterialItems).values(
          dto.materialItems.map((item) => ({
            batchId: batch.id,
            planId: plan.id,
            contractItemId: item.contractItemId,
            quantity: item.quantity,
            unitOfMeasurementSelected: item.unitOfMeasurementSelected,
            notes: item.notes,
          })),
        );
      }

      return { id: batch.id, reviewNumber: contract.legacyNumber?.trim() || contract.code };
    });
  }

  public async updateBatch(id: string, dto: UpdateProductionPlanBatchDto) {
    const batch = await this.requireOpenBatch(id);
    const [updated] = await this.db
      .update(productionPlanBatches)
      .set({
        ...(dto.plannedDeliveryDate !== undefined
          ? { plannedDeliveryDate: dto.plannedDeliveryDate ? new Date(dto.plannedDeliveryDate) : null }
          : {}),
        ...(dto.currentAction !== undefined ? { currentAction: dto.currentAction } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
      })
      .where(eq(productionPlanBatches.id, batch.id))
      .returning({ id: productionPlanBatches.id });
    return updated;
  }

  public async updateItems(id: string, dto: UpdateProductionPlanItemsDto) {
    const batch = await this.requireOpenBatch(id);
    const now = new Date();

    await this.db.transaction(async (tx) => {
      const unitItems = await tx.query.productionPlanItems.findMany({
        where: eq(productionPlanItems.batchId, batch.id),
      });
      const materialItems = await tx.query.productionPlanMaterialItems.findMany({
        where: eq(productionPlanMaterialItems.batchId, batch.id),
      });
      const unitById = new Map(unitItems.map((item) => [item.id, item]));
      const materialById = new Map(materialItems.map((item) => [item.id, item]));
      const completedUnitIds: string[] = [];

      for (const patch of dto.items) {
        const existing = unitById.get(patch.id);
        if (!existing) {
          throw new BadRequestException(translate('Plan unit item not found on this batch.', 'بند الوحدة غير موجود في هذه الدفعة.'));
        }
        if (!isOpen(existing) && (patch.action || patch.notes !== undefined)) {
          if (patch.action) {
            throw new BadRequestException(
              translate('Closed plan items cannot change state.', 'لا يمكن تغيير حالة بنود الخطة المغلقة.'),
            );
          }
        }
        if (!isOpen(existing)) continue;

        const next: Partial<typeof productionPlanItems.$inferInsert> = {};
        if (patch.notes !== undefined) next.notes = patch.notes;
        if (patch.action === 'complete') {
          next.completedAt = now;
          completedUnitIds.push(existing.productUnitId);
        } else if (patch.action === 'cancel') {
          next.cancelledAt = now;
        }
        if (Object.keys(next).length > 0) {
          await tx.update(productionPlanItems).set(next).where(eq(productionPlanItems.id, existing.id));
        }
      }

      for (const patch of dto.materialItems) {
        const existing = materialById.get(patch.id);
        if (!existing) {
          throw new BadRequestException(
            translate('Plan material item not found on this batch.', 'بند المادة غير موجود في هذه الدفعة.'),
          );
        }
        if (!isOpen(existing)) {
          if (patch.action || patch.completedQuantity !== undefined) {
            throw new BadRequestException(
              translate('Closed plan items cannot change state.', 'لا يمكن تغيير حالة بنود الخطة المغلقة.'),
            );
          }
          continue;
        }

        const planned = toNumber(existing.quantity);
        let completedQuantity =
          patch.completedQuantity !== undefined
            ? patch.completedQuantity
            : existing.completedQuantity == null
              ? null
              : toNumber(existing.completedQuantity);

        if (completedQuantity != null && completedQuantity - planned > QTY_EPSILON) {
          throw new BadRequestException(
            translate(
              'Completed quantity cannot exceed the planned quantity.',
              'لا يمكن أن تتجاوز الكمية المكتملة الكمية المخططة.',
            ),
          );
        }

        const next: Partial<typeof productionPlanMaterialItems.$inferInsert> = {};
        if (patch.notes !== undefined) next.notes = patch.notes;
        if (patch.completedQuantity !== undefined) {
          next.completedQuantity = patch.completedQuantity;
        }
        if (patch.action === 'complete') {
          next.completedAt = now;
          next.completedQuantity = planned;
        } else if (patch.action === 'cancel') {
          next.cancelledAt = now;
        }
        if (Object.keys(next).length > 0) {
          await tx.update(productionPlanMaterialItems).set(next).where(eq(productionPlanMaterialItems.id, existing.id));
        }
      }

      for (const productUnitId of completedUnitIds) {
        await this.maybeSetProductionFinished(tx, productUnitId, now);
      }
    });

    return this.getBatch(id);
  }

  public async carryOver(id: string, dto: CarryOverProductionPlanBatchDto, user: User) {
    const batch = await this.requireOpenBatch(id);
    const now = new Date();

    return await this.db.transaction(async (tx) => {
      const unitItems = await tx.query.productionPlanItems.findMany({
        where: eq(productionPlanItems.batchId, batch.id),
      });
      const materialItems = await tx.query.productionPlanMaterialItems.findMany({
        where: eq(productionPlanMaterialItems.batchId, batch.id),
      });
      const openUnits = unitItems.filter(isOpen);
      const openMaterials = materialItems.filter(isOpen);
      if (openUnits.length === 0 && openMaterials.length === 0) {
        throw new BadRequestException(
          translate('This batch has no open items to carry over.', 'لا توجد بنود مفتوحة لنقلها في هذه الدفعة.'),
        );
      }

      const progressById = new Map((dto.materialProgress ?? []).map((row) => [row.id, row.completedQuantity]));
      for (const item of openMaterials) {
        const completedQuantity = progressById.has(item.id)
          ? progressById.get(item.id)!
          : item.completedQuantity == null
            ? null
            : toNumber(item.completedQuantity);
        if (completedQuantity == null) {
          throw new BadRequestException(
            translate(
              'Completed quantity is required before carrying over a material line.',
              'الكمية المكتملة مطلوبة قبل ترحيل بند المادة.',
            ),
          );
        }
        if (completedQuantity < 0 || completedQuantity - toNumber(item.quantity) > QTY_EPSILON) {
          throw new BadRequestException(
            translate(
              'Completed quantity cannot exceed the planned quantity.',
              'لا يمكن أن تتجاوز الكمية المكتملة الكمية المخططة.',
            ),
          );
        }
        const fullyCompleted = Math.abs(completedQuantity - toNumber(item.quantity)) <= QTY_EPSILON;
        await tx
          .update(productionPlanMaterialItems)
          .set(
            fullyCompleted
              ? { completedQuantity, completedAt: now }
              : { completedQuantity, carriedOverAt: now },
          )
          .where(eq(productionPlanMaterialItems.id, item.id));
      }

      if (openUnits.length > 0) {
        await tx
          .update(productionPlanItems)
          .set({ carriedOverAt: now })
          .where(
            inArray(
              productionPlanItems.id,
              openUnits.map((item) => item.id),
            ),
          );
      }

      const [maxRow] = await tx
        .select({ maxNumber: sql<number>`coalesce(max(${productionPlanBatches.batchNumber}), 0)` })
        .from(productionPlanBatches)
        .where(and(eq(productionPlanBatches.planId, batch.planId), eq(productionPlanBatches.contractId, batch.contractId)));

      const [created] = await tx
        .insert(productionPlanBatches)
        .values({
          planId: batch.planId,
          contractId: batch.contractId,
          batchNumber: Number(maxRow?.maxNumber ?? 0) + 1,
          plannedDeliveryDate: dto.plannedDeliveryDate ? new Date(dto.plannedDeliveryDate) : null,
          notes: dto.notes,
          createdBy: user.id,
        })
        .returning();

      if (openUnits.length > 0) {
        await tx.insert(productionPlanItems).values(
          openUnits.map((item) => ({
            batchId: created.id,
            planId: batch.planId,
            productUnitId: item.productUnitId,
          })),
        );
      }

      if (openMaterials.length > 0) {
        const remainingRows = openMaterials
          .map((item) => {
            const completedQuantity = progressById.has(item.id)
              ? progressById.get(item.id)!
              : toNumber(item.completedQuantity);
            const remaining = toNumber(item.quantity) - completedQuantity;
            return { item, remaining };
          })
          .filter((row) => row.remaining > QTY_EPSILON);

        if (remainingRows.length > 0) {
          await tx.insert(productionPlanMaterialItems).values(
            remainingRows.map(({ item, remaining }) => ({
              batchId: created.id,
              planId: batch.planId,
              contractItemId: item.contractItemId,
              quantity: remaining,
              unitOfMeasurementSelected: item.unitOfMeasurementSelected,
            })),
          );
        }
      }

      const newChildren = await tx.query.productionPlanBatches.findFirst({
        where: eq(productionPlanBatches.id, created.id),
        with: { items: true, materialItems: true },
      });
      if (!newChildren || (newChildren.items.length === 0 && newChildren.materialItems.length === 0)) {
        throw new BadRequestException(
          translate(
            'Carry-over needs remaining unfinished work on at least one item.',
            'الترحيل يحتاج عملاً غير مكتمل متبقياً على بند واحد على الأقل.',
          ),
        );
      }

      return { id: created.id };
    });
  }

  public async cancelBatch(id: string, dto: CancelProductionPlanBatchDto, user: User) {
    const batch = await this.requireOpenBatch(id);
    const now = new Date();
    await this.db.transaction(async (tx) => {
      await tx
        .update(productionPlanBatches)
        .set({
          cancelledAt: now,
          cancelledBy: user.id,
          cancellationReason: dto.cancellationReason,
        })
        .where(eq(productionPlanBatches.id, batch.id));

      await tx
        .update(productionPlanItems)
        .set({ cancelledAt: now })
        .where(
          and(
            eq(productionPlanItems.batchId, batch.id),
            isNull(productionPlanItems.completedAt),
            isNull(productionPlanItems.cancelledAt),
            isNull(productionPlanItems.carriedOverAt),
          ),
        );

      await tx
        .update(productionPlanMaterialItems)
        .set({ cancelledAt: now })
        .where(
          and(
            eq(productionPlanMaterialItems.batchId, batch.id),
            isNull(productionPlanMaterialItems.completedAt),
            isNull(productionPlanMaterialItems.cancelledAt),
            isNull(productionPlanMaterialItems.carriedOverAt),
          ),
        );
    });
    return { id: batch.id };
  }

  public async clearProductionFinished(productUnitId: string) {
    const [unit] = await this.db
      .select({ id: productUnits.id })
      .from(productUnits)
      .where(eq(productUnits.id, productUnitId));
    if (!unit) {
      throw new NotFoundException(translate('Product unit not found.', 'وحدة المنتج غير موجودة.'));
    }
    await this.db.update(productUnits).set({ productionFinishedAt: null }).where(eq(productUnits.id, productUnitId));
    return { id: productUnitId, productionFinishedAt: null };
  }

  private async ensurePlan(department: ProductionSubDepartment, user: User) {
    const existing = await this.db.query.productionPlans.findFirst({
      where: eq(productionPlans.productionSubDepartment, department),
    });
    if (existing) return existing;

    try {
      const [created] = await this.db
        .insert(productionPlans)
        .values({
          code: sql`DEFAULT`,
          productionSubDepartment: department,
          createdBy: user.id,
        })
        .returning();
      return created;
    } catch {
      const raced = await this.db.query.productionPlans.findFirst({
        where: eq(productionPlans.productionSubDepartment, department),
      });
      if (raced) return raced;
      throw new ConflictException(
        translate('Could not create the department production plan.', 'تعذر إنشاء خطة إنتاج القسم.'),
      );
    }
  }

  private async requireActiveContract(contractId: string) {
    const [row] = await this.db
      .select({
        id: contracts.id,
        code: contracts.code,
        legacyNumber: contracts.legacyNumber,
        cancelledAt: contracts.cancelledAt,
        customerName: customers.name,
      })
      .from(contracts)
      .innerJoin(customers, eq(contracts.customerId, customers.id))
      .where(eq(contracts.id, contractId));
    if (!row) throw new NotFoundException(translate('Contract review not found.', 'مراجعة العقد غير موجودة.'));
    if (row.cancelledAt) {
      throw new BadRequestException(translate('Cancelled contract reviews cannot be planned.', 'لا يمكن تخطيط مراجعات العقود الملغاة.'));
    }
    return row;
  }

  private async requireOpenBatch(id: string) {
    const batch = await this.db.query.productionPlanBatches.findFirst({
      where: eq(productionPlanBatches.id, id),
    });
    if (!batch) {
      throw new NotFoundException(translate('Production plan batch not found.', 'دفعة خطة الإنتاج غير موجودة.'));
    }
    if (batch.cancelledAt) {
      throw new BadRequestException(translate('Cancelled batches cannot be changed.', 'لا يمكن تعديل الدفعات الملغاة.'));
    }
    return batch;
  }

  private async loadUnitCategories(unitIds: string[]) {
    const map = new Map<
      string,
      { categoryId: string; column: CategoryColumn; productTitle: string; productCode: string }
    >();
    if (unitIds.length === 0) return map;

    const rows = await this.db
      .select({
        unitId: productUnits.id,
        productCode: products.code,
        productTitle: products.title,
        categoryId: productCategoryMains.id,
        categoryTitle: productCategoryMains.title,
        categoryLegacyCode: productCategoryMains.legacyCode,
      })
      .from(productUnits)
      .innerJoin(contractItems, eq(productUnits.contractItemId, contractItems.id))
      .innerJoin(products, eq(contractItems.productCode, products.code))
      .innerJoin(productCategorySubs, eq(products.subCategoryId, productCategorySubs.id))
      .innerJoin(productCategoryMains, eq(productCategorySubs.mainCategoryId, productCategoryMains.id))
      .where(inArray(productUnits.id, unitIds));

    for (const row of rows) {
      map.set(row.unitId, {
        categoryId: row.categoryId,
        column: { id: row.categoryId, title: row.categoryTitle, legacyCode: row.categoryLegacyCode },
        productTitle: row.productTitle,
        productCode: row.productCode,
      });
    }
    return map;
  }

  private async loadMaterialCategories(contractItemIds: string[]) {
    const map = new Map<
      string,
      {
        categoryId: string;
        column: CategoryColumn;
        contractItemTitle: string | null;
        materialCode: string;
        materialTitle: string;
      }
    >();
    if (contractItemIds.length === 0) return map;

    const rows = await this.db
      .select({
        contractItemId: contractItems.id,
        contractItemTitle: contractItems.title,
        materialCode: materials.code,
        materialTitle: materials.title,
        categoryId: materialCategoryMains.id,
        categoryTitle: materialCategoryMains.title,
        categoryLegacyCode: materialCategoryMains.legacyCode,
      })
      .from(contractItems)
      .innerJoin(materials, eq(contractItems.materialCode, materials.code))
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .innerJoin(materialCategoryMains, eq(materialCategorySubs.mainCategoryId, materialCategoryMains.id))
      .where(inArray(contractItems.id, contractItemIds));

    for (const row of rows) {
      map.set(row.contractItemId, {
        categoryId: row.categoryId,
        column: { id: row.categoryId, title: row.categoryTitle, legacyCode: row.categoryLegacyCode },
        contractItemTitle: row.contractItemTitle,
        materialCode: row.materialCode,
        materialTitle: row.materialTitle,
      });
    }
    return map;
  }

  private async loadManufacturedMaterialLines(contractId: string) {
    const lines = await this.db
      .select({
        id: contractItems.id,
        title: contractItems.title,
        quantity: contractItems.quantity,
        unitOfMeasurementSelected: contractItems.unitOfMeasurementSelected,
        materialCode: materials.code,
        materialTitle: materials.title,
        baseUnit: materials.unitOfMeasurement,
        materialType: materials.materialType,
        categoryId: materialCategoryMains.id,
        categoryTitle: materialCategoryMains.title,
        categoryLegacyCode: materialCategoryMains.legacyCode,
      })
      .from(contractItems)
      .innerJoin(materials, eq(contractItems.materialCode, materials.code))
      .innerJoin(materialCategorySubs, eq(materials.subCategoryId, materialCategorySubs.id))
      .innerJoin(materialCategoryMains, eq(materialCategorySubs.mainCategoryId, materialCategoryMains.id))
      .where(
        and(
          eq(contractItems.contractId, contractId),
          eq(contractItems.itemType, LINE_ITEM_TYPES.MATERIAL),
          isNull(contractItems.cancelledAt),
          eq(materials.materialType, MATERIAL_TYPES.MANUFACTURED_MATERIAL),
        ),
      );

    const codes = [...new Set(lines.map((line) => line.materialCode))];
    const conversions =
      codes.length === 0
        ? []
        : await this.db
            .select({
              materialCode: materialUnitConversions.materialCode,
              unit: materialUnitConversions.unit,
              conversionFactorToBase: materialUnitConversions.conversionFactorToBase,
            })
            .from(materialUnitConversions)
            .where(inArray(materialUnitConversions.materialCode, codes));
    const conversionsByCode = new Map<string, UnitConversion[]>();
    for (const row of conversions) {
      const list = conversionsByCode.get(row.materialCode) ?? [];
      list.push({ unit: row.unit, conversionFactorToBase: Number(row.conversionFactorToBase) });
      conversionsByCode.set(row.materialCode, list);
    }

    return lines.map((line) => {
      const unit = line.unitOfMeasurementSelected!;
      const factor = resolveConversionFactor(unit, line.baseUnit, conversionsByCode.get(line.materialCode) ?? []);
      return {
        ...line,
        unitOfMeasurementSelected: unit,
        lineFactor: factor,
        quantityBase: toBaseQuantity(toNumber(line.quantity), factor),
        conversions: conversionsByCode.get(line.materialCode) ?? [],
      };
    });
  }

  private async allocatedMaterialByContractItem(planId: string, contractItemIds: string[]) {
    const allocated = new Map<string, number>();
    if (contractItemIds.length === 0) return allocated;

    const rows = await this.db
      .select({
        contractItemId: productionPlanMaterialItems.contractItemId,
        quantity: productionPlanMaterialItems.quantity,
        completedQuantity: productionPlanMaterialItems.completedQuantity,
        unitOfMeasurementSelected: productionPlanMaterialItems.unitOfMeasurementSelected,
        completedAt: productionPlanMaterialItems.completedAt,
        cancelledAt: productionPlanMaterialItems.cancelledAt,
        carriedOverAt: productionPlanMaterialItems.carriedOverAt,
        materialCode: materials.code,
        baseUnit: materials.unitOfMeasurement,
      })
      .from(productionPlanMaterialItems)
      .innerJoin(productionPlanBatches, eq(productionPlanMaterialItems.batchId, productionPlanBatches.id))
      .innerJoin(contractItems, eq(productionPlanMaterialItems.contractItemId, contractItems.id))
      .innerJoin(materials, eq(contractItems.materialCode, materials.code))
      .where(
        and(
          eq(productionPlanMaterialItems.planId, planId),
          inArray(productionPlanMaterialItems.contractItemId, contractItemIds),
        ),
      );

    const codes = [...new Set(rows.map((row) => row.materialCode))];
    const conversions =
      codes.length === 0
        ? []
        : await this.db
            .select({
              materialCode: materialUnitConversions.materialCode,
              unit: materialUnitConversions.unit,
              conversionFactorToBase: materialUnitConversions.conversionFactorToBase,
            })
            .from(materialUnitConversions)
            .where(inArray(materialUnitConversions.materialCode, codes));
    const conversionsByCode = new Map<string, UnitConversion[]>();
    for (const row of conversions) {
      const list = conversionsByCode.get(row.materialCode) ?? [];
      list.push({ unit: row.unit, conversionFactorToBase: Number(row.conversionFactorToBase) });
      conversionsByCode.set(row.materialCode, list);
    }

    for (const row of rows) {
      const factor = resolveConversionFactor(
        row.unitOfMeasurementSelected,
        row.baseUnit,
        conversionsByCode.get(row.materialCode) ?? [],
      );
      const qty = allocatedMaterialQuantity(row);
      allocated.set(row.contractItemId, (allocated.get(row.contractItemId) ?? 0) + toBaseQuantity(qty, factor));
    }
    return allocated;
  }

  private async assertUnitsEligible(tx: Tx, planId: string, contractId: string, unitIds: string[]) {
    if (unitIds.length === 0) return;
    const uniqueIds = [...new Set(unitIds)];
    if (uniqueIds.length !== unitIds.length) {
      throw new BadRequestException(translate('Duplicate product units are not allowed.', 'وحدات المنتج المكررة غير مسموحة.'));
    }

    const rows = await tx
      .select({
        id: productUnits.id,
        cancelledAt: productUnits.cancelledAt,
        contractId: contractItems.contractId,
        itemCancelledAt: contractItems.cancelledAt,
        sourceType: products.sourceType,
      })
      .from(productUnits)
      .innerJoin(contractItems, eq(productUnits.contractItemId, contractItems.id))
      .innerJoin(products, eq(contractItems.productCode, products.code))
      .where(inArray(productUnits.id, uniqueIds));

    if (rows.length !== uniqueIds.length) {
      throw new BadRequestException(translate('One or more product units were not found.', 'وحدة منتج واحدة أو أكثر غير موجودة.'));
    }
    for (const row of rows) {
      if (row.contractId !== contractId || row.itemCancelledAt || row.cancelledAt) {
        throw new BadRequestException(
          translate(
            'Each product unit must belong to the batch contract and must not be cancelled.',
            'يجب أن تنتمي كل وحدة منتج إلى عقد الدفعة وألا تكون ملغاة.',
          ),
        );
      }
      if (row.sourceType !== PRODUCT_SOURCE_TYPES.MANUFACTURED) {
        throw new BadRequestException(
          translate('Only manufactured product units can be planned.', 'يمكن تخطيط وحدات المنتجات المصنّعة فقط.'),
        );
      }
    }

    const occupying = await tx
      .select({ productUnitId: productionPlanItems.productUnitId })
      .from(productionPlanItems)
      .where(
        and(
          eq(productionPlanItems.planId, planId),
          inArray(productionPlanItems.productUnitId, uniqueIds),
          isNull(productionPlanItems.cancelledAt),
          isNull(productionPlanItems.carriedOverAt),
        ),
      );
    if (occupying.length > 0) {
      throw new ConflictException(
        translate(
          'A product unit is already planned on this department.',
          'وحدة المنتج مخططة بالفعل على هذا القسم.',
        ),
      );
    }
  }

  private async assertMaterialItemsEligible(
    tx: Tx,
    planId: string,
    contractId: string,
    items: CreateProductionPlanBatchDto['materialItems'],
  ) {
    if (items.length === 0) return;
    const uniqueIds = [...new Set(items.map((item) => item.contractItemId))];
    if (uniqueIds.length !== items.length) {
      throw new BadRequestException(
        translate('Duplicate material lines are not allowed on one batch.', 'بنود المواد المكررة غير مسموحة في الدفعة الواحدة.'),
      );
    }

    const lines = await this.loadManufacturedMaterialLines(contractId);
    const lineById = new Map(lines.map((line) => [line.id, line]));
    await this.materialUnitValidationService.assertValidSelectedUnits(
      items.map((item) => {
        const line = lineById.get(item.contractItemId);
        if (!line) {
          throw new BadRequestException(
            translate(
              'Each material line must be an active manufactured-material line on the batch contract.',
              'يجب أن يكون كل بند مادة بند مادة مصنّعة نشطاً على عقد الدفعة.',
            ),
          );
        }
        return { materialCode: line.materialCode, unitOfMeasurementSelected: item.unitOfMeasurementSelected };
      }),
    );

    const allocated = await this.allocatedMaterialByContractItem(planId, uniqueIds);
    for (const item of items) {
      const line = lineById.get(item.contractItemId)!;
      const factor = resolveConversionFactor(item.unitOfMeasurementSelected, line.baseUnit, line.conversions);
      const requestedBase = toBaseQuantity(item.quantity, factor);
      const remaining = line.quantityBase - (allocated.get(item.contractItemId) ?? 0);
      if (requestedBase - remaining > QTY_EPSILON) {
        throw new BadRequestException(
          translate(
            `Planned quantity for ${line.materialCode} exceeds the remaining contract quantity on this department.`,
            `الكمية المخططة للمادة ${line.materialCode} تتجاوز الكمية المتبقية من العقد على هذا القسم.`,
          ),
        );
      }
    }
  }

  private async maybeSetProductionFinished(tx: Tx, productUnitId: string, now: Date) {
    const openRows = await tx
      .select({ id: productionPlanItems.id })
      .from(productionPlanItems)
      .where(
        and(
          eq(productionPlanItems.productUnitId, productUnitId),
          isNull(productionPlanItems.completedAt),
          isNull(productionPlanItems.cancelledAt),
          isNull(productionPlanItems.carriedOverAt),
        ),
      );
    if (openRows.length > 0) return;

    await tx
      .update(productUnits)
      .set({ productionFinishedAt: now })
      .where(and(eq(productUnits.id, productUnitId), isNull(productUnits.productionFinishedAt)));
  }
}
