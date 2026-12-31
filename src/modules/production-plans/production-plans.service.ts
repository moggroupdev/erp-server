import {
  and,
  asc,
  desc,
  eq,
  exists,
  gte,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  not,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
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
  users,
} from 'src/database/schema';
import {
  LINE_ITEM_TYPES,
  MATERIAL_TYPES,
  MATERIAL_UNITS,
  PRODUCT_SOURCE_TYPES,
  PRODUCTION_PLAN_BATCH_STATUS_FILTERS,
} from 'src/utils/constants';
import { resolveConversionFactor, toBaseQuantity } from 'src/utils/helpers/unit-conversion';
import { translate } from 'src/utils/i18n/translate';
import { MaterialUnitValidationService } from 'src/utils/services/material-unit-validation.service';
import {
  type MaterialUnit,
  type ProductionPlanBatchState,
  type ProductionPlanBatchStatusFilter,
  type ProductionSubDepartment,
  type User,
} from 'src/utils/types';
import { ProductionPlanBoardQueryDto } from './dto/board-query.dto';
import { CancelProductionPlanBatchDto } from './dto/cancel-production-plan-batch.dto';
import { CarryOverProductionPlanBatchDto } from './dto/carry-over-production-plan-batch.dto';
import { CreateProductionPlanBatchDto } from './dto/create-production-plan-batch.dto';
import { ProductionPlanItemIdsDto } from './dto/production-plan-item-ids.dto';
import { UpdateProductionPlanCurrentActionDto } from './dto/update-production-plan-current-action.dto';
import { UpdateProductionPlanDeliveryDateDto } from './dto/update-production-plan-delivery-date.dto';
import { UpdateProductionPlanNotesDto } from './dto/update-production-plan-notes.dto';

const QTY_EPSILON = 1e-9;
const USER_COLUMNS = { id: true, name: true } as const;

type Tx = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

/** Completed over planned quantity for one unit of measurement. */
type ProgressPart = { unit: MaterialUnit; completed: number; total: number };
type CategoryColumn = { id: string; title: string; legacyCode: string };

type UnitConversion = { unit: MaterialUnit; conversionFactorToBase: number };

function toNumber(value: string | number | null | undefined): number {
  return value == null ? 0 : Number(value);
}

function isOpen(row: { completedAt: Date | null; cancelledAt: Date | null; carriedOverAt: Date | null }) {
  return row.completedAt == null && row.cancelledAt == null && row.carriedOverAt == null;
}

/** Must agree with `batchStatusCondition`, which applies the same rules in SQL. */
function deriveBatchState(
  batch: { cancelledAt: Date | null },
  children: { completedAt: Date | null; cancelledAt: Date | null; carriedOverAt: Date | null }[],
): ProductionPlanBatchState {
  if (batch.cancelledAt) return PRODUCTION_PLAN_BATCH_STATUS_FILTERS.CANCELLED;
  if (children.some(isOpen)) return PRODUCTION_PLAN_BATCH_STATUS_FILTERS.OPEN;
  if (children.some((row) => row.completedAt)) return PRODUCTION_PLAN_BATCH_STATUS_FILTERS.COMPLETED;
  if (children.some((row) => row.carriedOverAt)) return PRODUCTION_PLAN_BATCH_STATUS_FILTERS.CARRIED_OVER;
  return PRODUCTION_PLAN_BATCH_STATUS_FILTERS.CANCELLED;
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

function addProgress(
  target: Map<string, ProgressPart[]>,
  categoryId: string,
  unit: MaterialUnit,
  completed: number,
  total: number,
) {
  const parts = target.get(categoryId) ?? [];
  const existing = parts.find((part) => part.unit === unit);
  if (existing) {
    existing.completed += completed;
    existing.total += total;
  } else {
    parts.push({ unit, completed, total });
  }
  target.set(categoryId, parts);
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

  public async getBoard(query: ProductionPlanBoardQueryDto) {
    const { department, status = PRODUCTION_PLAN_BATCH_STATUS_FILTERS.OPEN, from, to } = query;
    const plan = await this.ensurePlan(department);
    const today = startOfToday();

    const matchingBatchIds = this.db
      .select({ id: productionPlanBatches.id })
      .from(productionPlanBatches)
      .where(
        and(
          eq(productionPlanBatches.planId, plan.id),
          this.batchStatusCondition(status, today),
          from ? gte(productionPlanBatches.plannedDeliveryDate, new Date(from)) : undefined,
          to ? lte(productionPlanBatches.plannedDeliveryDate, new Date(to)) : undefined,
        ),
      );

    const batches = await this.db.query.productionPlanBatches.findMany({
      where: inArray(productionPlanBatches.id, matchingBatchIds),
      with: {
        contract: {
          columns: { id: true, code: true, legacyNumber: true },
          with: { customer: { columns: { id: true, name: true } } },
        },
        cancelledBy: { columns: USER_COLUMNS },
        items: true,
        materialItems: true,
      },
      orderBy: [asc(productionPlanBatches.plannedDeliveryDate), asc(productionPlanBatches.createdAt)],
    });

    const unitIds = [...new Set(batches.flatMap((batch) => batch.items.map((item) => item.productUnitId)))];
    const contractItemIds = [...new Set(batches.flatMap((batch) => batch.materialItems.map((item) => item.contractItemId)))];

    const unitMeta = await this.loadUnitCategories(unitIds);
    const materialMeta = await this.loadMaterialCategories(contractItemIds);

    const productColumns = new Map<string, CategoryColumn>();
    const materialColumns = new Map<string, CategoryColumn>();

    const rows = batches.map((batch) => {
      const children = [...batch.items, ...batch.materialItems];
      const state = deriveBatchState(batch, children);
      // Carried-over rows are never this batch's remaining work. Cancelled rows leave the total
      // unless the whole batch is cancelled, so that row still shows what was planned.
      const countsCancelledRows = state === PRODUCTION_PLAN_BATCH_STATUS_FILTERS.CANCELLED;
      const isCounted = (row: (typeof children)[number]) =>
        row.carriedOverAt == null && (countsCancelledRows || isOpen(row) || row.completedAt != null);
      // Keep carried-over categories on the board so the empty cell can still open the batch items.
      const isOnBoard = (row: (typeof children)[number]) => isCounted(row) || row.carriedOverAt != null;

      const products = new Map<string, ProgressPart[]>();
      const materialsProgress = new Map<string, ProgressPart[]>();

      for (const item of batch.items) {
        const meta = unitMeta.get(item.productUnitId);
        if (!meta || !isOnBoard(item)) continue;
        productColumns.set(meta.categoryId, meta.column);
        if (!products.has(meta.categoryId)) products.set(meta.categoryId, []);
        if (isCounted(item)) addProgress(products, meta.categoryId, MATERIAL_UNITS.COUNT, item.completedAt ? 1 : 0, 1);
      }

      for (const item of batch.materialItems) {
        const meta = materialMeta.get(item.contractItemId);
        if (!meta || !isOnBoard(item)) continue;
        materialColumns.set(meta.categoryId, meta.column);
        if (!materialsProgress.has(meta.categoryId)) materialsProgress.set(meta.categoryId, []);
        if (!isCounted(item)) continue;
        addProgress(
          materialsProgress,
          meta.categoryId,
          item.unitOfMeasurementSelected,
          toNumber(item.completedQuantity),
          toNumber(item.quantity),
        );
      }

      // Sum of the row's own cells. Material quantities are added as entered, whatever their unit.
      const grandTotal = { completed: 0, total: 0 };
      for (const part of [...products.values(), ...materialsProgress.values()].flat()) {
        grandTotal.completed += part.completed;
        grandTotal.total += part.total;
      }

      return {
        id: batch.id,
        batchNumber: batch.batchNumber,
        contractId: batch.contractId,
        reviewNumber: batch.contract.legacyNumber?.trim() || batch.contract.code,
        customerId: batch.contract.customer.id,
        customerName: batch.contract.customer.name,
        plannedDeliveryDate: batch.plannedDeliveryDate,
        weekNumber: batch.plannedDeliveryDate ? saturdayWeekNumber(batch.plannedDeliveryDate) : null,
        completedPercent: grandTotal.total === 0 ? 0 : Math.round((grandTotal.completed / grandTotal.total) * 100),
        notes: batch.notes,
        currentAction: batch.currentAction,
        state,
        overdue:
          state === PRODUCTION_PLAN_BATCH_STATUS_FILTERS.OPEN &&
          batch.plannedDeliveryDate != null &&
          batch.plannedDeliveryDate < today,
        cancelledAt: batch.cancelledAt,
        cancellationReason: batch.cancellationReason,
        cancelledByUser: batch.cancelledBy,
        carriedOverUnitCount: batch.items.filter((item) => item.carriedOverAt != null).length,
        carriedOverMaterialCount: batch.materialItems.filter((item) => item.carriedOverAt != null).length,
        products: Object.fromEntries(products),
        materials: Object.fromEntries(materialsProgress),
        grandTotal,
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
        cancelledBy: { columns: USER_COLUMNS },
        createdBy: { columns: USER_COLUMNS },
        carriedOverFromBatch: { columns: { id: true, batchNumber: true } },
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
    const actorIds = [
      ...new Set(
        [...batch.items, ...batch.materialItems].flatMap((item) =>
          [item.completedBy, item.cancelledBy, item.carriedOverBy].filter((id): id is string => !!id),
        ),
      ),
    ];
    const actorRows =
      actorIds.length === 0
        ? []
        : await this.db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, actorIds));
    const actorById = new Map(actorRows.map((row) => [row.id, row]));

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
      cancelledByUser: batch.cancelledBy,
      createdAt: batch.createdAt,
      createdByUser: batch.createdBy,
      carriedOverFromBatch: batch.carriedOverFromBatch
        ? { id: batch.carriedOverFromBatch.id, batchNumber: batch.carriedOverFromBatch.batchNumber }
        : null,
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
          completedByUser: item.completedBy ? (actorById.get(item.completedBy) ?? null) : null,
          cancelledAt: item.cancelledAt,
          cancelledByUser: item.cancelledBy ? (actorById.get(item.cancelledBy) ?? null) : null,
          carriedOverAt: item.carriedOverAt,
          carriedOverByUser: item.carriedOverBy ? (actorById.get(item.carriedOverBy) ?? null) : null,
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
          completedByUser: item.completedBy ? (actorById.get(item.completedBy) ?? null) : null,
          cancelledAt: item.cancelledAt,
          cancelledByUser: item.cancelledBy ? (actorById.get(item.cancelledBy) ?? null) : null,
          carriedOverAt: item.carriedOverAt,
          carriedOverByUser: item.carriedOverBy ? (actorById.get(item.carriedOverBy) ?? null) : null,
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

  public async getEligible(department: ProductionSubDepartment, contractId: string) {
    const contract = await this.requireActiveContract(contractId);
    const plan = await this.ensurePlan(department);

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
    const allocated = await this.allocatedMaterialByContractItem(
      plan.id,
      materialLines.map((line) => line.id),
    );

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
    const plan = await this.ensurePlan(dto.department);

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

  public async updateCurrentAction(id: string, dto: UpdateProductionPlanCurrentActionDto) {
    const batch = await this.requireOpenBatch(id);
    const [updated] = await this.db
      .update(productionPlanBatches)
      .set({ currentAction: dto.currentAction ?? null })
      .where(eq(productionPlanBatches.id, batch.id))
      .returning({ id: productionPlanBatches.id });
    return updated;
  }

  public async updateDeliveryDate(id: string, dto: UpdateProductionPlanDeliveryDateDto) {
    const batch = await this.requireOpenBatch(id);
    const [updated] = await this.db
      .update(productionPlanBatches)
      .set({ plannedDeliveryDate: dto.plannedDeliveryDate ? new Date(dto.plannedDeliveryDate) : null })
      .where(eq(productionPlanBatches.id, batch.id))
      .returning({ id: productionPlanBatches.id });
    return updated;
  }

  public async updateNotes(id: string, dto: UpdateProductionPlanNotesDto) {
    const batch = await this.requireOpenBatch(id);
    const [updated] = await this.db
      .update(productionPlanBatches)
      .set({ notes: dto.notes ?? null })
      .where(eq(productionPlanBatches.id, batch.id))
      .returning({ id: productionPlanBatches.id });
    return updated;
  }

  public async completeUnits(id: string, dto: ProductionPlanItemIdsDto, user: User) {
    return this.closeUnits(id, dto.itemIds, user, 'complete');
  }

  public async cancelUnits(id: string, dto: ProductionPlanItemIdsDto, user: User) {
    return this.closeUnits(id, dto.itemIds, user, 'cancel');
  }

  public async completeMaterials(id: string, dto: ProductionPlanItemIdsDto, user: User) {
    return this.closeMaterials(id, dto.itemIds, user, 'complete');
  }

  public async cancelMaterials(id: string, dto: ProductionPlanItemIdsDto, user: User) {
    return this.closeMaterials(id, dto.itemIds, user, 'cancel');
  }

  public async updateUnitItemNotes(id: string, itemId: string, dto: UpdateProductionPlanNotesDto) {
    const batch = await this.requireOpenBatch(id);
    const item = await this.db.query.productionPlanItems.findFirst({
      where: and(eq(productionPlanItems.id, itemId), eq(productionPlanItems.batchId, batch.id)),
    });
    if (!item) {
      throw new NotFoundException(
        translate('Plan unit item not found on this batch.', 'بند الوحدة غير موجود في هذه الدفعة.'),
      );
    }
    if (!isOpen(item)) {
      throw new BadRequestException(
        translate('Closed plan items cannot change notes.', 'لا يمكن تغيير ملاحظات بنود الخطة المغلقة.'),
      );
    }
    await this.db
      .update(productionPlanItems)
      .set({ notes: dto.notes ?? null })
      .where(eq(productionPlanItems.id, item.id));
    return this.getBatch(id);
  }

  public async updateMaterialItemNotes(id: string, itemId: string, dto: UpdateProductionPlanNotesDto) {
    const batch = await this.requireOpenBatch(id);
    const item = await this.db.query.productionPlanMaterialItems.findFirst({
      where: and(eq(productionPlanMaterialItems.id, itemId), eq(productionPlanMaterialItems.batchId, batch.id)),
    });
    if (!item) {
      throw new NotFoundException(
        translate('Plan material item not found on this batch.', 'بند المادة غير موجود في هذه الدفعة.'),
      );
    }
    if (!isOpen(item)) {
      throw new BadRequestException(
        translate('Closed plan items cannot change notes.', 'لا يمكن تغيير ملاحظات بنود الخطة المغلقة.'),
      );
    }
    await this.db
      .update(productionPlanMaterialItems)
      .set({ notes: dto.notes ?? null })
      .where(eq(productionPlanMaterialItems.id, item.id));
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
              ? { completedQuantity, completedAt: now, completedBy: user.id }
              : { completedQuantity, carriedOverAt: now, carriedOverBy: user.id },
          )
          .where(eq(productionPlanMaterialItems.id, item.id));
      }

      if (openUnits.length > 0) {
        await tx
          .update(productionPlanItems)
          .set({ carriedOverAt: now, carriedOverBy: user.id })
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
          carriedOverFromBatchId: batch.id,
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
        .set({ cancelledAt: now, cancelledBy: user.id })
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
        .set({ cancelledAt: now, cancelledBy: user.id })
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

  /** SQL form of `deriveBatchState`, for a query selecting from `production_plan_batches`. */
  private batchStatusCondition(status: ProductionPlanBatchStatusFilter, today: Date): SQL | undefined {
    type ChildTable = typeof productionPlanItems | typeof productionPlanMaterialItems;
    const hasChild = (condition: (table: ChildTable) => SQL | undefined) =>
      or(
        ...[productionPlanItems, productionPlanMaterialItems].map((table) =>
          exists(
            this.db
              .select({ one: sql`1` })
              .from(table)
              .where(and(eq(table.batchId, productionPlanBatches.id), condition(table))),
          ),
        ),
      )!;

    const notCancelled = isNull(productionPlanBatches.cancelledAt);
    const hasOpen = hasChild((table) =>
      and(isNull(table.completedAt), isNull(table.cancelledAt), isNull(table.carriedOverAt)),
    );
    const hasCompleted = hasChild((table) => isNotNull(table.completedAt));
    const hasCarriedOver = hasChild((table) => isNotNull(table.carriedOverAt));

    switch (status) {
      case PRODUCTION_PLAN_BATCH_STATUS_FILTERS.OPEN:
        return and(notCancelled, hasOpen);
      case PRODUCTION_PLAN_BATCH_STATUS_FILTERS.OVERDUE:
        return and(notCancelled, hasOpen, lt(productionPlanBatches.plannedDeliveryDate, today));
      case PRODUCTION_PLAN_BATCH_STATUS_FILTERS.COMPLETED:
        return and(notCancelled, not(hasOpen), hasCompleted);
      case PRODUCTION_PLAN_BATCH_STATUS_FILTERS.CARRIED_OVER:
        return and(notCancelled, not(hasOpen), not(hasCompleted), hasCarriedOver);
      case PRODUCTION_PLAN_BATCH_STATUS_FILTERS.CANCELLED:
        return or(isNotNull(productionPlanBatches.cancelledAt), not(or(hasOpen, hasCompleted, hasCarriedOver)!));
      case PRODUCTION_PLAN_BATCH_STATUS_FILTERS.ALL:
        return undefined;
    }
  }

  private async ensurePlan(department: ProductionSubDepartment) {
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
      throw new BadRequestException(
        translate('Cancelled contract reviews cannot be planned.', 'لا يمكن تخطيط مراجعات العقود الملغاة.'),
      );
    }
    return row;
  }

  private async closeUnits(id: string, itemIds: string[], user: User, action: 'complete' | 'cancel') {
    const batch = await this.requireOpenBatch(id);
    const now = new Date();

    await this.db.transaction(async (tx) => {
      const unitItems = await tx.query.productionPlanItems.findMany({
        where: and(eq(productionPlanItems.batchId, batch.id), inArray(productionPlanItems.id, itemIds)),
      });
      if (unitItems.length !== itemIds.length) {
        throw new BadRequestException(
          translate('Plan unit item not found on this batch.', 'بند الوحدة غير موجود في هذه الدفعة.'),
        );
      }
      for (const item of unitItems) {
        if (!isOpen(item)) {
          throw new BadRequestException(
            translate('Closed plan items cannot change state.', 'لا يمكن تغيير حالة بنود الخطة المغلقة.'),
          );
        }
      }

      await tx
        .update(productionPlanItems)
        .set(action === 'complete' ? { completedAt: now, completedBy: user.id } : { cancelledAt: now, cancelledBy: user.id })
        .where(inArray(productionPlanItems.id, itemIds));

      if (action === 'complete') {
        for (const item of unitItems) {
          await this.maybeSetProductionFinished(tx, item.productUnitId, now);
        }
      }
    });

    return this.getBatch(id);
  }

  private async closeMaterials(id: string, itemIds: string[], user: User, action: 'complete' | 'cancel') {
    const batch = await this.requireOpenBatch(id);
    const now = new Date();

    await this.db.transaction(async (tx) => {
      const materialItems = await tx.query.productionPlanMaterialItems.findMany({
        where: and(eq(productionPlanMaterialItems.batchId, batch.id), inArray(productionPlanMaterialItems.id, itemIds)),
      });
      if (materialItems.length !== itemIds.length) {
        throw new BadRequestException(
          translate('Plan material item not found on this batch.', 'بند المادة غير موجود في هذه الدفعة.'),
        );
      }
      for (const item of materialItems) {
        if (!isOpen(item)) {
          throw new BadRequestException(
            translate('Closed plan items cannot change state.', 'لا يمكن تغيير حالة بنود الخطة المغلقة.'),
          );
        }
      }

      if (action === 'complete') {
        for (const item of materialItems) {
          await tx
            .update(productionPlanMaterialItems)
            .set({
              completedAt: now,
              completedBy: user.id,
              completedQuantity: item.quantity,
            })
            .where(eq(productionPlanMaterialItems.id, item.id));
        }
      } else {
        await tx
          .update(productionPlanMaterialItems)
          .set({ cancelledAt: now, cancelledBy: user.id })
          .where(inArray(productionPlanMaterialItems.id, itemIds));
      }
    });

    return this.getBatch(id);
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
    const map = new Map<string, { categoryId: string; column: CategoryColumn; productTitle: string; productCode: string }>();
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
      throw new BadRequestException(
        translate('Duplicate product units are not allowed.', 'وحدات المنتج المكررة غير مسموحة.'),
      );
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
      throw new BadRequestException(
        translate('One or more product units were not found.', 'وحدة منتج واحدة أو أكثر غير موجودة.'),
      );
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
        translate('A product unit is already planned on this department.', 'وحدة المنتج مخططة بالفعل على هذا القسم.'),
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
        translate(
          'Duplicate material lines are not allowed on one batch.',
          'بنود المواد المكررة غير مسموحة في الدفعة الواحدة.',
        ),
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
