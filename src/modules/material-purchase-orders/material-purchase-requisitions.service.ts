import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DRIZZLE, type DrizzleDB } from 'src/database/database.constants';
import {
  materialPurchaseOrderItemRequisitionItems,
  materialPurchaseOrderItems,
  materialPurchaseOrders,
  materialPurchaseRequisitionItems,
  materialPurchaseRequisitions,
  materialUnitConversions,
  materials,
  productionSubDepartmentManagers,
  suppliers,
} from 'src/database/schema';
import { APPROVAL_DECISIONS } from 'src/utils/constants';
import { QueryParams, User, type ApprovalDecision, type MaterialUnit, type ProductionSubDepartment } from 'src/utils/types';
import { translate } from 'src/utils/i18n/translate';
import {
  materialUnitConversionsExtra,
  type MaterialUnitConversionSummary,
} from 'src/utils/extras/material-unit-conversions-extra';
import { convertUnitPrice } from 'src/utils/helpers/unit-conversion';
import { MaterialUnitValidationService } from 'src/utils/services/material-unit-validation.service';
import { QueryBuilderService } from 'src/utils/services/query-builder.service';
import { CreateMaterialPurchaseRequisitionDto } from './dto/create-material-purchase-requisition.dto';
import { CreateMaterialPurchaseRequisitionItemDto } from './dto/create-material-purchase-requisition-item.dto';
import { UpdateMaterialPurchaseRequisitionDto } from './dto/update-material-purchase-requisition.dto';
import { UpdateMaterialPurchaseRequisitionItemDto } from './dto/update-material-purchase-requisition-item.dto';
import { RejectMaterialPurchaseRequisitionDto } from './dto/reject-material-purchase-requisition.dto';

const MATERIAL_COLUMNS = {
  code: true,
  title: true,
  materialType: true,
  unitOfMeasurement: true,
  subCategoryId: true,
  unitPrice: true,
  quantity: true,
  minimumStock: true,
} as const;

const USER_COLUMNS = { id: true, name: true } as const;

type RequisitionRow = typeof materialPurchaseRequisitions.$inferSelect;
type ApprovalSlot = 'planning' | 'inventoryControl' | 'manager';
type LastPurchaseSnapshot = {
  lastPurchasePrice: number;
  lastPurchaseDate: Date;
  lastPurchaseVendor: string;
};

@Injectable()
export class MaterialPurchaseRequisitionsService {
  constructor(
    @Inject(DRIZZLE) private db: DrizzleDB,
    private queryBuilderService: QueryBuilderService,
    private materialUnitValidationService: MaterialUnitValidationService,
  ) {}

  public async create(createDto: CreateMaterialPurchaseRequisitionDto, user: User) {
    const { items, ...header } = createDto;
    this.assertNoDuplicateMaterials(items.map((item) => item.materialCode));
    await this.materialUnitValidationService.assertValidSelectedUnits(items);

    const forStock = header.forStock === true;
    const productionSubDepartment = forStock ? null : (header.productionSubDepartment ?? null);
    this.assertStockDepartmentPair(forStock, productionSubDepartment);

    const productionSubDepartmentManagerId = forStock
      ? null
      : await this.resolveSubDepartmentManagerId(productionSubDepartment!);

    return await this.db.transaction(async (tx) => {
      const [requisition] = await tx
        .insert(materialPurchaseRequisitions)
        .values({
          forStock,
          productionSubDepartment,
          productionSubDepartmentManagerId,
          notes: header.notes,
          code: sql`DEFAULT`,
          createdBy: user.id,
        })
        .returning();

      const insertedItems = await tx
        .insert(materialPurchaseRequisitionItems)
        .values(
          items.map((item) => ({
            materialPurchaseRequisitionId: requisition.id,
            materialCode: item.materialCode,
            unitOfMeasurementSelected: item.unitOfMeasurementSelected,
            quantityRequested: item.quantityRequested,
            notes: item.notes,
          })),
        )
        .returning();

      return { ...requisition, items: insertedItems };
    });
  }

  public async list(queryParams: QueryParams) {
    return await this.queryBuilderService.execute(materialPurchaseRequisitions, queryParams, {
      filtering: true,
      searchableFields: ['code', 'notes'],
      fieldLimiting: true,
      sorting: true,
      pagination: true,
      withRelations: { createdBy: { columns: USER_COLUMNS } },
    });
  }

  public async get(id: string) {
    const requisition = await this.db.query.materialPurchaseRequisitions.findFirst({
      where: eq(materialPurchaseRequisitions.id, id),
      with: {
        createdBy: { columns: USER_COLUMNS },
        productionSubDepartmentManager: { columns: USER_COLUMNS },
        planningDecidedBy: { columns: USER_COLUMNS },
        inventoryControlDecidedBy: { columns: USER_COLUMNS },
        managerDecidedBy: { columns: USER_COLUMNS },
        items: { with: { material: { columns: MATERIAL_COLUMNS, extras: materialUnitConversionsExtra } } },
      },
    });

    if (!requisition) this.throwNotFound(id);

    const lastPurchaseByMaterialCode = await this.getLastPurchaseByMaterialCode(
      requisition.items.map((item) => item.materialCode),
    );
    const allocatedByItemId = await this.getAllocatedQuantityByRequisitionItemIds(
      requisition.items.map((item) => item.id),
    );

    return {
      ...requisition,
      items: requisition.items.map((item) => {
        const lastPurchase = lastPurchaseByMaterialCode.get(item.materialCode);
        const { unitPrice, quantity, minimumStock, ...material } = item.material;
        const quantityAllocated = allocatedByItemId.get(item.id) ?? 0;
        const quantityRequested = Number(item.quantityRequested);

        return {
          ...item,
          material,
          unitPrice: Number(unitPrice),
          quantity: Number(quantity),
          minimumStock: minimumStock != null ? Number(minimumStock) : null,
          lastPurchasePrice: lastPurchase?.lastPurchasePrice ?? null,
          lastPurchaseDate: lastPurchase?.lastPurchaseDate ?? null,
          lastPurchaseVendor: lastPurchase?.lastPurchaseVendor ?? null,
          quantityRemaining: Math.max(0, quantityRequested - quantityAllocated),
        };
      }),
    };
  }

  /** Fully approved requisition lines with remaining qty > 0, optionally filtered by material. */
  public async listOpenItems(materialCode?: string, excludeMaterialPurchaseOrderId?: string) {
    const trimmedCode = materialCode?.trim() || undefined;
    const excludeOrderId = excludeMaterialPurchaseOrderId?.trim() || undefined;
    if (
      excludeOrderId &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(excludeOrderId)
    ) {
      throw new BadRequestException(translate('Invalid purchase order id.', 'معرف أمر التوريد غير صالح.'));
    }

    const allocatedExcludingOrder = excludeOrderId
      ? sql`and ${materialPurchaseOrderItemRequisitionItems.materialPurchaseOrderItemId} not in (
          select ${materialPurchaseOrderItems.id}
          from ${materialPurchaseOrderItems}
          where ${materialPurchaseOrderItems.materialPurchaseOrderId} = ${excludeOrderId}
        )`
      : sql``;

    const rows = await this.db
      .select({
        requisitionItemId: materialPurchaseRequisitionItems.id,
        requisitionId: materialPurchaseRequisitions.id,
        requisitionCode: materialPurchaseRequisitions.code,
        forStock: materialPurchaseRequisitions.forStock,
        productionSubDepartment: materialPurchaseRequisitions.productionSubDepartment,
        materialCode: materialPurchaseRequisitionItems.materialCode,
        materialTitle: materials.title,
        materialType: materials.materialType,
        unitOfMeasurement: materials.unitOfMeasurement,
        unitConversions: sql<MaterialUnitConversionSummary[]>`(
          select coalesce(
            json_agg(json_build_object(
              'id', muc.id,
              'unit', muc.unit,
              'conversionFactorToBase', muc.conversion_factor_to_base
            )),
            '[]'::json
          )
          from material_unit_conversions muc
          where muc.material_code = ${materials.code}
        )`,
        unitOfMeasurementSelected: materialPurchaseRequisitionItems.unitOfMeasurementSelected,
        quantityRequested: materialPurchaseRequisitionItems.quantityRequested,
        quantityAllocated: sql<string>`coalesce((
          select sum(${materialPurchaseOrderItemRequisitionItems.quantityAllocated})
          from ${materialPurchaseOrderItemRequisitionItems}
          where ${materialPurchaseOrderItemRequisitionItems.materialPurchaseRequisitionItemId} = ${materialPurchaseRequisitionItems.id}
          ${allocatedExcludingOrder}
        ), 0)`,
      })
      .from(materialPurchaseRequisitionItems)
      .innerJoin(
        materialPurchaseRequisitions,
        eq(materialPurchaseRequisitionItems.materialPurchaseRequisitionId, materialPurchaseRequisitions.id),
      )
      .innerJoin(materials, eq(materialPurchaseRequisitionItems.materialCode, materials.code))
      .where(
        and(
          eq(materialPurchaseRequisitions.isPreGoLive, false),
          eq(materialPurchaseRequisitions.planningDecision, APPROVAL_DECISIONS.APPROVED),
          eq(materialPurchaseRequisitions.inventoryControlDecision, APPROVAL_DECISIONS.APPROVED),
          eq(materialPurchaseRequisitions.managerDecision, APPROVAL_DECISIONS.APPROVED),
          trimmedCode ? eq(materialPurchaseRequisitionItems.materialCode, trimmedCode) : undefined,
        ),
      )
      .orderBy(desc(materialPurchaseRequisitions.createdAt), materialPurchaseRequisitionItems.materialCode);

    return rows
      .map((row) => {
        const quantityRequested = Number(row.quantityRequested);
        const quantityAllocated = Number(row.quantityAllocated);
        const quantityRemaining = Math.max(0, quantityRequested - quantityAllocated);
        return {
          requisitionItemId: row.requisitionItemId,
          requisitionId: row.requisitionId,
          requisitionCode: row.requisitionCode,
          forStock: row.forStock,
          productionSubDepartment: row.productionSubDepartment as ProductionSubDepartment | null,
          materialCode: row.materialCode,
          materialTitle: row.materialTitle,
          materialType: row.materialType,
          unitOfMeasurement: row.unitOfMeasurement as MaterialUnit,
          unitConversions: row.unitConversions ?? [],
          unitOfMeasurementSelected: row.unitOfMeasurementSelected as MaterialUnit,
          quantityRequested,
          quantityAllocated,
          quantityRemaining,
        };
      })
      .filter((row) => row.quantityRemaining > 1e-9);
  }

  public async updateHeader(id: string, updateDto: UpdateMaterialPurchaseRequisitionDto) {
    const requisition = await this.requireRequisition(id);
    this.assertEditable(requisition);

    const forStockTouches = updateDto.forStock !== undefined || updateDto.productionSubDepartment !== undefined;
    if (!forStockTouches) {
      const [updated] = await this.db
        .update(materialPurchaseRequisitions)
        .set(updateDto)
        .where(eq(materialPurchaseRequisitions.id, id))
        .returning();
      return updated;
    }

    const nextForStock = updateDto.forStock !== undefined ? updateDto.forStock === true : requisition.forStock;
    const nextDepartment =
      nextForStock
        ? null
        : updateDto.productionSubDepartment !== undefined
          ? (updateDto.productionSubDepartment ?? null)
          : (requisition.productionSubDepartment as ProductionSubDepartment | null);

    this.assertStockDepartmentPair(nextForStock, nextDepartment);

    const values: {
      forStock: boolean;
      productionSubDepartment: ProductionSubDepartment | null;
      productionSubDepartmentManagerId: string | null;
      notes?: string | null;
    } = {
      forStock: nextForStock,
      productionSubDepartment: nextDepartment,
      productionSubDepartmentManagerId: null,
    };

    if (updateDto.notes !== undefined) {
      values.notes = updateDto.notes;
    }

    if (nextForStock) {
      values.productionSubDepartmentManagerId = null;
    } else if (
      nextDepartment !== requisition.productionSubDepartment ||
      nextForStock !== requisition.forStock
    ) {
      values.productionSubDepartmentManagerId = await this.resolveSubDepartmentManagerId(nextDepartment!);
    } else {
      values.productionSubDepartmentManagerId = requisition.productionSubDepartmentManagerId;
    }

    const [updated] = await this.db
      .update(materialPurchaseRequisitions)
      .set(values)
      .where(eq(materialPurchaseRequisitions.id, id))
      .returning();

    return updated;
  }

  public async addItem(id: string, createDto: CreateMaterialPurchaseRequisitionItemDto) {
    const requisition = await this.requireRequisition(id);
    this.assertEditable(requisition);
    await this.materialUnitValidationService.assertValidSelectedUnits([createDto]);
    await this.assertMaterialNotOnRequisition(id, createDto.materialCode);

    const [inserted] = await this.db
      .insert(materialPurchaseRequisitionItems)
      .values({
        materialPurchaseRequisitionId: id,
        materialCode: createDto.materialCode,
        unitOfMeasurementSelected: createDto.unitOfMeasurementSelected,
        quantityRequested: createDto.quantityRequested,
        notes: createDto.notes,
      })
      .returning();

    return inserted;
  }

  public async updateItem(id: string, itemId: string, updateDto: UpdateMaterialPurchaseRequisitionItemDto) {
    const requisition = await this.requireRequisition(id);
    this.assertEditable(requisition);

    const existing = await this.requireItem(id, itemId);

    const nextMaterialCode = updateDto.materialCode ?? existing.materialCode;
    const nextUnit = updateDto.unitOfMeasurementSelected ?? existing.unitOfMeasurementSelected;

    if (updateDto.materialCode !== undefined || updateDto.unitOfMeasurementSelected !== undefined) {
      await this.materialUnitValidationService.assertValidSelectedUnits([{ materialCode: nextMaterialCode, unitOfMeasurementSelected: nextUnit }]);
    }

    if (updateDto.materialCode !== undefined && updateDto.materialCode !== existing.materialCode) {
      await this.assertMaterialNotOnRequisition(id, updateDto.materialCode, itemId);
    }

    const [updated] = await this.db
      .update(materialPurchaseRequisitionItems)
      .set(updateDto)
      .where(eq(materialPurchaseRequisitionItems.id, itemId))
      .returning();

    return updated;
  }

  public async deleteItem(id: string, itemId: string) {
    const requisition = await this.requireRequisition(id);
    this.assertEditable(requisition);
    await this.requireItem(id, itemId);

    const items = await this.db.query.materialPurchaseRequisitionItems.findMany({
      where: eq(materialPurchaseRequisitionItems.materialPurchaseRequisitionId, id),
      columns: { id: true },
    });

    if (items.length <= 1) {
      throw new BadRequestException(
        translate('A purchase requisition must keep at least one item.', 'يجب أن يحتفظ طلب الشراء ببند واحد على الأقل.'),
      );
    }

    const [deleted] = await this.db
      .delete(materialPurchaseRequisitionItems)
      .where(eq(materialPurchaseRequisitionItems.id, itemId))
      .returning();

    return deleted;
  }

  public async approvePlanning(id: string, user: User) {
    return this.decideGate(id, user, 'planning', APPROVAL_DECISIONS.APPROVED);
  }

  public async rejectPlanning(id: string, rejectDto: RejectMaterialPurchaseRequisitionDto, user: User) {
    return this.decideGate(id, user, 'planning', APPROVAL_DECISIONS.REJECTED, rejectDto.reason);
  }

  public async approveInventoryControl(id: string, user: User) {
    return this.decideGate(id, user, 'inventoryControl', APPROVAL_DECISIONS.APPROVED);
  }

  public async rejectInventoryControl(id: string, rejectDto: RejectMaterialPurchaseRequisitionDto, user: User) {
    return this.decideGate(id, user, 'inventoryControl', APPROVAL_DECISIONS.REJECTED, rejectDto.reason);
  }

  public async approveManager(id: string, user: User) {
    return this.decideGate(id, user, 'manager', APPROVAL_DECISIONS.APPROVED);
  }

  public async rejectManager(id: string, rejectDto: RejectMaterialPurchaseRequisitionDto, user: User) {
    return this.decideGate(id, user, 'manager', APPROVAL_DECISIONS.REJECTED, rejectDto.reason);
  }

  // ============================== PRIVATE METHODS ==============================

  private async decideGate(
    id: string,
    user: User,
    slot: ApprovalSlot,
    decision: Exclude<ApprovalDecision, 'pending'>,
    reason?: string,
  ) {
    const requisition = await this.requireRequisition(id);
    this.assertNotPreGoLive(requisition);

    if (this.isRejected(requisition)) {
      throw new BadRequestException(
        translate('Cannot record a decision on a rejected purchase requisition.', 'لا يمكن تسجيل قرار على طلب شراء مرفوض.'),
      );
    }

    if (this.gateDecision(requisition, slot) !== APPROVAL_DECISIONS.PENDING) {
      throw new BadRequestException(translate('This decision has already been recorded.', 'تم تسجيل هذا القرار مسبقاً.'));
    }

    const trimmedReason = reason?.trim() || null;

    if (decision === APPROVAL_DECISIONS.REJECTED && !trimmedReason) {
      throw new BadRequestException(translate('Rejection reason is required.', 'سبب الرفض مطلوب.'));
    }

    const now = new Date();
    const patch =
      slot === 'planning'
        ? {
            planningDecision: decision,
            planningDecidedAt: now,
            planningDecidedBy: user.id,
            planningDecisionReason: decision === APPROVAL_DECISIONS.REJECTED ? trimmedReason : null,
          }
        : slot === 'inventoryControl'
          ? {
              inventoryControlDecision: decision,
              inventoryControlDecidedAt: now,
              inventoryControlDecidedBy: user.id,
              inventoryControlDecisionReason: decision === APPROVAL_DECISIONS.REJECTED ? trimmedReason : null,
            }
          : {
              managerDecision: decision,
              managerDecidedAt: now,
              managerDecidedBy: user.id,
              managerDecisionReason: decision === APPROVAL_DECISIONS.REJECTED ? trimmedReason : null,
            };

    const [updated] = await this.db
      .update(materialPurchaseRequisitions)
      .set(patch)
      .where(eq(materialPurchaseRequisitions.id, id))
      .returning();

    return updated;
  }

  private async requireRequisition(id: string): Promise<RequisitionRow> {
    const requisition = await this.db.query.materialPurchaseRequisitions.findFirst({
      where: eq(materialPurchaseRequisitions.id, id),
    });

    if (!requisition) this.throwNotFound(id);
    return requisition;
  }

  private async requireItem(requisitionId: string, itemId: string) {
    const item = await this.db.query.materialPurchaseRequisitionItems.findFirst({
      where: and(
        eq(materialPurchaseRequisitionItems.id, itemId),
        eq(materialPurchaseRequisitionItems.materialPurchaseRequisitionId, requisitionId),
      ),
    });

    if (!item) {
      throw new NotFoundException(
        translate(
          `Purchase requisition item with ID ${itemId} does not exist for requisition ${requisitionId}.`,
          `لا يوجد بند طلب شراء بالمعرف ${itemId} لطلب الشراء ${requisitionId}.`,
        ),
      );
    }

    return item;
  }

  private assertNotPreGoLive(requisition: RequisitionRow) {
    if (requisition.isPreGoLive) {
      throw new BadRequestException(
        translate(
          'This purchase requisition is from the pre-go-live period and cannot be changed.',
          'طلب الشراء هذا من فترة ما قبل التشغيل ولا يمكن تعديله.',
        ),
      );
    }
  }

  private assertEditable(requisition: RequisitionRow) {
    this.assertNotPreGoLive(requisition);
    if (this.hasAnyDecision(requisition)) {
      throw new BadRequestException(
        translate(
          'Cannot edit a purchase requisition after any decision has been recorded.',
          'لا يمكن تعديل طلب شراء بعد تسجيل أي قرار.',
        ),
      );
    }
  }

  private gateDecision(requisition: RequisitionRow, slot: ApprovalSlot): ApprovalDecision {
    if (slot === 'planning') return requisition.planningDecision as ApprovalDecision;
    if (slot === 'inventoryControl') return requisition.inventoryControlDecision as ApprovalDecision;
    return requisition.managerDecision as ApprovalDecision;
  }

  private hasAnyDecision(requisition: RequisitionRow) {
    return (
      this.gateDecision(requisition, 'planning') !== APPROVAL_DECISIONS.PENDING ||
      this.gateDecision(requisition, 'inventoryControl') !== APPROVAL_DECISIONS.PENDING ||
      this.gateDecision(requisition, 'manager') !== APPROVAL_DECISIONS.PENDING
    );
  }

  private isRejected(requisition: RequisitionRow) {
    return (
      this.gateDecision(requisition, 'planning') === APPROVAL_DECISIONS.REJECTED ||
      this.gateDecision(requisition, 'inventoryControl') === APPROVAL_DECISIONS.REJECTED ||
      this.gateDecision(requisition, 'manager') === APPROVAL_DECISIONS.REJECTED
    );
  }

  private assertNoDuplicateMaterials(materialCodes: string[]) {
    if (new Set(materialCodes).size !== materialCodes.length) {
      throw new ConflictException(
        translate(
          'Duplicate materials are not allowed on the same purchase requisition.',
          'لا يُسمح بتكرار المواد في نفس طلب الشراء.',
        ),
      );
    }
  }

  private assertStockDepartmentPair(forStock: boolean, productionSubDepartment: ProductionSubDepartment | null) {
    if (forStock && productionSubDepartment != null) {
      throw new BadRequestException(
        translate(
          'A stock requisition cannot have a production department.',
          'طلب الشراء للمخزون لا يمكن أن يحتوي على قسم إنتاج.',
        ),
      );
    }

    if (!forStock && productionSubDepartment == null) {
      throw new BadRequestException(
        translate(
          'A production sub-department is required when the requisition is not for stock.',
          'قسم الإنتاج الفرعي مطلوب عندما لا يكون طلب الشراء للمخزون.',
        ),
      );
    }
  }

  private async resolveSubDepartmentManagerId(productionSubDepartment: ProductionSubDepartment) {
    const assignment = await this.db.query.productionSubDepartmentManagers.findFirst({
      where: eq(productionSubDepartmentManagers.subDepartment, productionSubDepartment),
      columns: { managerId: true },
    });

    return assignment?.managerId ?? null;
  }

  private async assertMaterialNotOnRequisition(requisitionId: string, materialCode: string, excludeItemId?: string) {
    const existing = await this.db.query.materialPurchaseRequisitionItems.findFirst({
      where: and(
        eq(materialPurchaseRequisitionItems.materialPurchaseRequisitionId, requisitionId),
        eq(materialPurchaseRequisitionItems.materialCode, materialCode),
      ),
      columns: { id: true },
    });

    if (existing && existing.id !== excludeItemId) {
      throw new ConflictException(
        translate(
          `Material ${materialCode} is already on this purchase requisition.`,
          `المادة ${materialCode} موجودة بالفعل في طلب الشراء هذا.`,
        ),
      );
    }
  }

  private async getLastPurchaseByMaterialCode(materialCodes: string[]) {
    const uniqueCodes = [...new Set(materialCodes)];
    if (uniqueCodes.length === 0) return new Map<string, LastPurchaseSnapshot>();

    const rows = await this.db
      .selectDistinctOn([materialPurchaseOrderItems.materialCode], {
        materialCode: materialPurchaseOrderItems.materialCode,
        unitPrice: materialPurchaseOrderItems.unitPrice,
        unitOfMeasurementSelected: materialPurchaseOrderItems.unitOfMeasurementSelected,
        purchaseDate: materialPurchaseOrders.createdAt,
        vendorName: suppliers.name,
      })
      .from(materialPurchaseOrderItems)
      .innerJoin(materialPurchaseOrders, eq(materialPurchaseOrderItems.materialPurchaseOrderId, materialPurchaseOrders.id))
      .innerJoin(suppliers, eq(materialPurchaseOrders.supplierId, suppliers.id))
      .where(
        and(inArray(materialPurchaseOrderItems.materialCode, uniqueCodes), isNull(materialPurchaseOrders.cancelledAt)),
      )
      .orderBy(materialPurchaseOrderItems.materialCode, desc(materialPurchaseOrders.createdAt));

    if (rows.length === 0) return new Map<string, LastPurchaseSnapshot>();

    const purchasedCodes = [...new Set(rows.map((row) => row.materialCode))];

    const [materialRows, conversionRows] = await Promise.all([
      this.db
        .select({ code: materials.code, unitOfMeasurement: materials.unitOfMeasurement })
        .from(materials)
        .where(inArray(materials.code, purchasedCodes)),
      this.db
        .select({
          materialCode: materialUnitConversions.materialCode,
          unit: materialUnitConversions.unit,
          conversionFactorToBase: materialUnitConversions.conversionFactorToBase,
        })
        .from(materialUnitConversions)
        .where(inArray(materialUnitConversions.materialCode, purchasedCodes)),
    ]);

    const baseUnitByCode = new Map(materialRows.map((row) => [row.code, row.unitOfMeasurement as MaterialUnit]));
    const conversionsByCode = new Map<string, { unit: MaterialUnit; conversionFactorToBase: number }[]>();
    for (const row of conversionRows) {
      const list = conversionsByCode.get(row.materialCode) ?? [];
      list.push({ unit: row.unit as MaterialUnit, conversionFactorToBase: Number(row.conversionFactorToBase) });
      conversionsByCode.set(row.materialCode, list);
    }

    return new Map(
      rows.map((row) => {
        const baseUnit = baseUnitByCode.get(row.materialCode);
        const purchaseUnit = row.unitOfMeasurementSelected as MaterialUnit;
        const unitPrice = Number(row.unitPrice);
        const lastPurchasePrice = baseUnit
          ? convertUnitPrice(unitPrice, purchaseUnit, baseUnit, baseUnit, conversionsByCode.get(row.materialCode) ?? [])
          : unitPrice;

        return [
          row.materialCode,
          {
            lastPurchasePrice,
            lastPurchaseDate: row.purchaseDate,
            lastPurchaseVendor: row.vendorName,
          },
        ];
      }),
    );
  }

  private async getAllocatedQuantityByRequisitionItemIds(itemIds: string[]) {
    const result = new Map<string, number>();
    for (const id of itemIds) result.set(id, 0);
    if (itemIds.length === 0) return result;

    const rows = await this.db
      .select({
        requisitionItemId: materialPurchaseOrderItemRequisitionItems.materialPurchaseRequisitionItemId,
        quantityAllocated: sql<string>`coalesce(sum(${materialPurchaseOrderItemRequisitionItems.quantityAllocated}), 0)`,
      })
      .from(materialPurchaseOrderItemRequisitionItems)
      .where(inArray(materialPurchaseOrderItemRequisitionItems.materialPurchaseRequisitionItemId, itemIds))
      .groupBy(materialPurchaseOrderItemRequisitionItems.materialPurchaseRequisitionItemId);

    for (const row of rows) {
      result.set(row.requisitionItemId, Number(row.quantityAllocated));
    }

    return result;
  }

  private throwNotFound(id: string): never {
    throw new NotFoundException(
      translate(`Material purchase requisition with ID ${id} does not exist.`, `لا يوجد طلب شراء مواد بالمعرف ${id}.`),
    );
  }
}
