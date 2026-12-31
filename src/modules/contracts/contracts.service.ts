import { and, asc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DRIZZLE, type DrizzleDB } from 'src/database/database.constants';
import {
  contractItems,
  contracts,
  customerReceptionItems,
  customerReceptionMaterialItems,
  customerReturnMaterialItems,
  customers,
  deliveryItems,
  deliveryMaterialItems,
  installationItems,
  inventoryTransactionItems,
  inventoryTransactions,
  maintenanceOrderItems,
  manufacturedMaterialBoms,
  materialPurchaseRequisitionItemContractItems,
  materialUnitConversions,
  materials,
  productDimensions,
  productionPlanBatches,
  productionPlanItems,
  productionPlanMaterialItems,
  productPurchaseOrderItems,
  productPurchaseReceiptItems,
  productStandardBoms,
  productUnits,
  products,
} from 'src/database/schema';
import {
  CONTRACT_BOQ_SKIP_REASONS,
  INVENTORY_TRANSACTION_TYPES,
  LINE_ITEM_TYPES,
  PRODUCT_BOM_STATUSES,
  PRODUCT_SOURCE_TYPES,
} from 'src/utils/constants';
import { materialUnitConversionsExtra } from 'src/utils/extras/material-unit-conversions-extra';
import { resolveConversionFactor, toBaseQuantity } from 'src/utils/helpers/unit-conversion';
import { getLocale } from 'src/utils/i18n/locale.context';
import { translate } from 'src/utils/i18n/translate';
import { MaterialUnitValidationService } from 'src/utils/services/material-unit-validation.service';
import { QueryBuilderService } from 'src/utils/services/query-builder.service';
import { type LineItemType, type MaterialUnit, type QueryParams, type User } from 'src/utils/types';
import { aggregateContractBoq, usesMmRecipe, type BoqMaterialLine } from './contract-boq';
import { CancelContractDto } from './dto/cancel-contract.dto';
import { ContractBoqQueryDto } from './dto/contract-boq-query.dto';
import { CreateLegacyContractDto } from './dto/create-legacy-contract.dto';
import { CreateLegacyContractItemDto } from './dto/create-legacy-contract-item.dto';
import { UpdateLegacyContractDto } from './dto/update-legacy-contract.dto';
import { UpdateLegacyContractItemDto } from './dto/update-legacy-contract-item.dto';
import { UpdateLegacyContractLineDto } from './dto/update-legacy-contract-line.dto';
import { ValidateLegacyContractDto } from './dto/validate-legacy-contract.dto';
import { ValidateLegacyContractItemsDto } from './dto/validate-legacy-contract-items.dto';
import {
  ValidateLegacyContractUnitsDto,
  ValidateUpdateLegacyContractUnitsDto,
} from './dto/validate-legacy-contract-units.dto';

const USER_COLUMNS = { id: true, name: true } as const;
const CUSTOMER_COLUMNS = { id: true, code: true, name: true } as const;

function toNumber(value: string | number): number {
  return Number(value);
}

function toNullableNumber(value: string | number | null): number | null {
  return value == null ? null : Number(value);
}

function firstDuplicate(values: string[]): string | undefined {
  const seen = new Set<string>();
  for (const value of values) {
    if (seen.has(value)) return value;
    seen.add(value);
  }
  return undefined;
}

function sameInstant(left: Date | null, right: Date | null) {
  if (left == null && right == null) return true;
  if (left == null || right == null) return false;
  return left.getTime() === right.getTime();
}

function legacyTotalAmount(items: { quantity: number; unitPrice: number | null }[]) {
  return items.reduce<number | null>((sum, item) => {
    if (sum == null || item.unitPrice == null) return null;
    return sum + item.quantity * item.unitPrice;
  }, 0);
}

function isProductLine(item: { itemType: LineItemType }) {
  return item.itemType === LINE_ITEM_TYPES.PRODUCT;
}

function isMaterialLine(item: { itemType: LineItemType }) {
  return item.itemType === LINE_ITEM_TYPES.MATERIAL;
}

function lineLabel(item: { productCode?: string | null; materialCode?: string | null; title?: string | null; id?: string }) {
  return item.productCode || item.materialCode || item.title || item.id || 'line';
}

/** Kept material lines whose material_code changes, ordered so a line that frees a code is written before the line that takes it. */
function orderKeptMaterialCodeChanges(
  items: UpdateLegacyContractItemDto[],
  existingItemById: Map<string, { materialCode: string | null }>,
): UpdateLegacyContractItemDto[] {
  const changing = items.filter(
    (item) =>
      !!item.id &&
      isMaterialLine(item) &&
      !!item.materialCode &&
      existingItemById.get(item.id)?.materialCode != null &&
      existingItemById.get(item.id)!.materialCode !== item.materialCode,
  );
  if (changing.length <= 1) return changing;

  const holderByCurrentCode = new Map<string, string>();
  for (const item of items) {
    if (!item.id || !isMaterialLine(item)) continue;
    const currentCode = existingItemById.get(item.id)?.materialCode;
    if (currentCode) holderByCurrentCode.set(currentCode, item.id);
  }

  const changingIds = new Set(changing.map((item) => item.id!));
  const dependents = new Map<string, string[]>();
  const indegree = new Map<string, number>();
  for (const item of changing) {
    dependents.set(item.id!, []);
    indegree.set(item.id!, 0);
  }

  for (const item of changing) {
    const holderId = holderByCurrentCode.get(item.materialCode!);
    if (!holderId || holderId === item.id || !changingIds.has(holderId)) continue;
    dependents.get(holderId)!.push(item.id!);
    indegree.set(item.id!, (indegree.get(item.id!) ?? 0) + 1);
  }

  const queue = [...indegree.entries()].filter(([, degree]) => degree === 0).map(([id]) => id);
  const orderedIds: string[] = [];
  while (queue.length > 0) {
    const id = queue.shift()!;
    orderedIds.push(id);
    for (const nextId of dependents.get(id) ?? []) {
      const nextDegree = (indegree.get(nextId) ?? 0) - 1;
      indegree.set(nextId, nextDegree);
      if (nextDegree === 0) queue.push(nextId);
    }
  }

  if (orderedIds.length !== changing.length) {
    throw new ConflictException(
      translate(
        'Save one material change at a time. These lines cannot swap materials in one save.',
        'احفظ تغييراً واحداً للمادة في كل مرة. لا يمكن تبديل مواد هذه البنود في حفظ واحد.',
      ),
    );
  }

  const byId = new Map(changing.map((item) => [item.id!, item]));
  return orderedIds.map((id) => byId.get(id)!);
}

type UnitConversion = { unit: MaterialUnit; conversionFactorToBase: number };

@Injectable()
export class ContractsService {
  constructor(
    @Inject(DRIZZLE) private db: DrizzleDB,
    private queryBuilderService: QueryBuilderService,
    private materialUnitValidationService: MaterialUnitValidationService,
  ) {}

  public async list(queryParams: QueryParams) {
    return this.listContracts(queryParams);
  }

  /** Contract reviews that have an active line for this product, with that line's dimension. */
  public async listByProduct(code: string, queryParams: QueryParams) {
    const productCode = await this.assertProductExists(code);
    const listed = await this.listContracts(queryParams, [
      this.contractsWithActiveItem(eq(contractItems.productCode, productCode)),
    ]);

    const dimensionsByContract = await this.activeProductDimensionsByContract(
      productCode,
      listed.data.flatMap((row) => (row.id ? [row.id] : [])),
    );

    return {
      ...listed,
      data: listed.data.map((row) => ({
        ...row,
        productDimensions: row.id ? (dimensionsByContract.get(row.id) ?? []) : [],
      })),
    };
  }

  /** Contract reviews that have an active line for this material. */
  public async listByMaterial(code: string, queryParams: QueryParams) {
    const materialCode = await this.assertMaterialExists(code);
    return this.listContracts(queryParams, [this.contractsWithActiveItem(eq(contractItems.materialCode, materialCode))]);
  }

  private async listContracts(queryParams: QueryParams, extraConditions: SQL[] = []) {
    const status = typeof queryParams.status === 'string' ? queryParams.status : undefined;
    const statusCondition = this.statusCondition(status);
    const additionalConditions = statusCondition ? [...extraConditions, statusCondition] : extraConditions;

    const listed = await this.queryBuilderService.execute<{ id: string; totalAmount: string | number | null }>(
      contracts,
      queryParams,
      {
        filtering: true,
        searchableFields: ['code', 'legacyNumber', 'legacyWorkOrderNumber', 'notes'],
        fieldLimiting: true,
        sorting: true,
        pagination: true,
        additionalConditions: additionalConditions.length > 0 ? additionalConditions : undefined,
        withRelations: {
          customer: { columns: CUSTOMER_COLUMNS },
          createdBy: { columns: USER_COLUMNS },
        },
      },
    );

    return {
      ...listed,
      data: listed.data.map((row) => ({
        ...row,
        totalAmount: row.totalAmount == null ? row.totalAmount : toNumber(row.totalAmount),
      })),
    };
  }

  private async activeProductDimensionsByContract(productCode: string, contractIds: string[]) {
    const grouped = new Map<
      string,
      { id: string; length: number | null; depth: number | null; diameter: number | null; height: number }[]
    >();
    if (contractIds.length === 0) return grouped;

    const rows = await this.db
      .select({
        contractId: contractItems.contractId,
        dimensionId: productDimensions.id,
        length: productDimensions.length,
        depth: productDimensions.depth,
        diameter: productDimensions.diameter,
        height: productDimensions.height,
      })
      .from(contractItems)
      .innerJoin(productDimensions, eq(contractItems.productDimensionId, productDimensions.id))
      .where(
        and(
          inArray(contractItems.contractId, contractIds),
          eq(contractItems.productCode, productCode),
          isNull(contractItems.cancelledAt),
        ),
      )
      .orderBy(asc(productDimensions.height), asc(productDimensions.id));

    for (const row of rows) {
      const dimensions = grouped.get(row.contractId) ?? [];
      if (dimensions.some((dimension) => dimension.id === row.dimensionId)) continue;
      dimensions.push({
        id: row.dimensionId,
        length: toNullableNumber(row.length),
        depth: toNullableNumber(row.depth),
        diameter: toNullableNumber(row.diameter),
        height: toNumber(row.height),
      });
      grouped.set(row.contractId, dimensions);
    }

    return grouped;
  }

  // Cancelled lines are amendments, so they do not keep a contract review on the item page.
  private contractsWithActiveItem(itemMatch: SQL) {
    return inArray(
      contracts.id,
      this.db
        .select({ id: contractItems.contractId })
        .from(contractItems)
        .where(and(itemMatch, isNull(contractItems.cancelledAt))),
    );
  }

  private async assertProductExists(code: string) {
    const productCode = code.trim();
    if (!productCode) {
      throw new NotFoundException(translate('Product code is required.', 'كود المنتج مطلوب.'));
    }

    const product = await this.db.query.products.findFirst({
      where: eq(products.code, productCode),
      columns: { code: true },
    });
    if (!product) {
      throw new NotFoundException(
        translate(`Product with code ${productCode} does not exist.`, `لا يوجد منتج بالكود ${productCode}.`),
      );
    }

    return productCode;
  }

  private async assertMaterialExists(code: string) {
    const materialCode = code.trim();
    if (!materialCode) {
      throw new NotFoundException(translate('Material code is required.', 'كود المادة مطلوب.'));
    }

    const material = await this.db.query.materials.findFirst({
      where: eq(materials.code, materialCode),
      columns: { code: true },
    });
    if (!material) {
      throw new NotFoundException(
        translate(`Material with code ${materialCode} does not exist.`, `لا توجد مادة بالكود ${materialCode}.`),
      );
    }

    return materialCode;
  }

  public async get(id: string) {
    const contract = await this.db.query.contracts.findFirst({
      where: eq(contracts.id, id),
      with: {
        customer: { columns: CUSTOMER_COLUMNS },
        deliveryAddress: { columns: { id: true, addressLine: true, cityId: true, countryId: true } },
        createdBy: { columns: USER_COLUMNS },
        cancelledByUser: { columns: USER_COLUMNS },
        inquiry: { columns: { id: true, status: true } },
        preview: { columns: { id: true, scheduledAt: true } },
        offer: { columns: { id: true, status: true } },
        items: {
          with: {
            product: { columns: { code: true, title: true } },
            productDimension: {
              columns: { id: true, length: true, depth: true, diameter: true, height: true, bomStatus: true },
            },
            material: {
              columns: { code: true, title: true, unitOfMeasurement: true, materialType: true },
              extras: materialUnitConversionsExtra,
            },
            productUnits: {
              columns: {
                id: true,
                serialNumber: true,
                supplierSerialNumber: true,
                productionFinishedAt: true,
                receivedAt: true,
                deliveredAt: true,
                installedAt: true,
                customerReceivedAt: true,
                warrantyStartedAt: true,
                notes: true,
                cancelledAt: true,
              },
            },
          },
        },
      },
    });

    if (!contract) {
      throw new NotFoundException(
        translate(`Contract review with ID ${id} does not exist.`, `لا توجد مراجعة عقد بالمعرف ${id}.`),
      );
    }

    const materialItemsForProgress = contract.items
      .filter((item) => item.itemType === LINE_ITEM_TYPES.MATERIAL && item.material)
      .map((item) => ({
        id: item.id,
        quantity: item.quantity,
        unitOfMeasurementSelected: item.unitOfMeasurementSelected as MaterialUnit,
        material: {
          unitOfMeasurement: item.material!.unitOfMeasurement as MaterialUnit,
          unitConversions: (item.material!.unitConversions ?? []).map((conversion) => ({
            unit: conversion.unit as MaterialUnit,
            conversionFactorToBase: Number(conversion.conversionFactorToBase),
          })),
        },
      }));

    const progressByItemId = await this.getReceptionQuantityProgressByContractItemId(materialItemsForProgress);
    const unitIds = contract.items.flatMap((item) => (item.productUnits ?? []).map((unit) => unit.id));
    const [referencedUnitIds, referencedItemIds] = await Promise.all([
      this.referencedProductUnitIds(unitIds),
      this.referencedContractItemIds(contract.items.map((item) => item.id)),
    ]);

    return {
      ...contract,
      totalAmount: toNullableNumber(contract.totalAmount),
      discountPct: toNullableNumber(contract.discountPct),
      items: contract.items.map((item) => {
        const progress = progressByItemId.get(item.id);
        const material = item.material
          ? {
              ...item.material,
              unitConversions: (item.material.unitConversions ?? []).map((conversion) => ({
                ...conversion,
                conversionFactorToBase: Number(conversion.conversionFactorToBase),
              })),
            }
          : null;
        const productUnits = (item.productUnits ?? []).map((unit) => ({
          ...unit,
          isInUse: referencedUnitIds.has(unit.id),
        }));

        return {
          ...item,
          quantity: toNumber(item.quantity),
          unitPrice: toNullableNumber(item.unitPrice),
          product: item.product ?? null,
          productDimension: item.productDimension
            ? {
                ...item.productDimension,
                length: toNullableNumber(item.productDimension.length),
                depth: toNullableNumber(item.productDimension.depth),
                diameter: toNullableNumber(item.productDimension.diameter),
                height: toNumber(item.productDimension.height),
              }
            : null,
          material,
          productUnits,
          isInUse: referencedItemIds.has(item.id) || productUnits.some((unit) => unit.isInUse),
          ...(item.itemType === LINE_ITEM_TYPES.MATERIAL
            ? {
                quantityReceived: progress?.quantityReceived ?? 0,
                quantityRemaining: progress?.quantityRemaining ?? toNumber(item.quantity),
              }
            : {}),
        };
      }),
    };
  }

  /** Material requirement for the given product lines and quantities, from each dimension's current ready BOM. */
  public async getBoq(id: string, dto: ContractBoqQueryDto) {
    const contract = await this.db.query.contracts.findFirst({
      where: eq(contracts.id, id),
      columns: { id: true, cancelledAt: true },
    });
    if (!contract) {
      throw new NotFoundException(
        translate(`Contract review with ID ${id} does not exist.`, `لا توجد مراجعة عقد بالمعرف ${id}.`),
      );
    }
    if (contract.cancelledAt) {
      throw new BadRequestException(
        translate(
          'A BOQ cannot be generated for a cancelled contract review.',
          'لا يمكن توليد جدول كميات لمراجعة عقد ملغاة.',
        ),
      );
    }

    const quantityByItemId = new Map(dto.items.map((item) => [item.contractItemId, item.quantity]));
    const lines = await this.db
      .select({
        id: contractItems.id,
        title: contractItems.title,
        quantity: contractItems.quantity,
        productDimensionId: productDimensions.id,
        bomStatus: productDimensions.bomStatus,
        productCode: products.code,
        productTitle: products.title,
      })
      .from(contractItems)
      .innerJoin(productDimensions, eq(contractItems.productDimensionId, productDimensions.id))
      .innerJoin(products, eq(productDimensions.productCode, products.code))
      .where(
        and(
          inArray(contractItems.id, [...quantityByItemId.keys()]),
          eq(contractItems.contractId, id),
          eq(contractItems.itemType, LINE_ITEM_TYPES.PRODUCT),
          isNull(contractItems.cancelledAt),
        ),
      );
    if (lines.length !== quantityByItemId.size) {
      throw new BadRequestException(
        translate(
          'Each line must be an active product line on this contract review.',
          'يجب أن يكون كل بند بند منتج نشطاً في مراجعة العقد هذه.',
        ),
      );
    }

    const notReadyCodes = [
      ...new Set(lines.filter((line) => line.bomStatus !== PRODUCT_BOM_STATUSES.READY).map((line) => line.productCode)),
    ];
    if (notReadyCodes.length > 0) {
      throw new BadRequestException(
        translate(
          `The BOM is not ready for: ${notReadyCodes.join(', ')}.`,
          `قائمة المواد غير جاهزة للمنتجات: ${notReadyCodes.join('، ')}.`,
        ),
      );
    }

    const quantityByDimension = new Map<string, number>();
    for (const line of lines) {
      const requested = quantityByItemId.get(line.id) ?? 0;
      const contractQuantity = toNumber(line.quantity);
      if (requested > contractQuantity) {
        throw new BadRequestException(
          translate(
            `Quantity for ${line.productCode} cannot exceed the contract quantity of ${contractQuantity}.`,
            `لا يمكن أن تتجاوز كمية ${line.productCode} كمية العقد البالغة ${contractQuantity}.`,
          ),
        );
      }
      quantityByDimension.set(line.productDimensionId, (quantityByDimension.get(line.productDimensionId) ?? 0) + requested);
    }

    const bomLines = await this.db
      .select({
        productDimensionId: productStandardBoms.productDimensionId,
        productionSubDepartment: productStandardBoms.productionSubDepartment,
        mmSourcingType: productStandardBoms.mmSourcingType,
        quantityRequired: productStandardBoms.quantityRequired,
        unitOfMeasurementSelected: productStandardBoms.unitOfMeasurementSelected,
        materialCode: materials.code,
        materialTitle: materials.title,
        materialType: materials.materialType,
        baseUnit: materials.unitOfMeasurement,
      })
      .from(productStandardBoms)
      .innerJoin(materials, eq(productStandardBoms.materialCode, materials.code))
      .where(
        and(
          inArray(productStandardBoms.productDimensionId, [...quantityByDimension.keys()]),
          eq(productStandardBoms.noLongerUsed, false),
        ),
      );

    const mmCodes = [...new Set(bomLines.filter(usesMmRecipe).map((line) => line.materialCode))];
    const components =
      mmCodes.length === 0
        ? []
        : await this.db
            .select({
              manufacturedMaterialCode: manufacturedMaterialBoms.manufacturedMaterialCode,
              quantityRequired: manufacturedMaterialBoms.quantityRequired,
              unitOfMeasurementSelected: manufacturedMaterialBoms.unitOfMeasurementSelected,
              materialCode: materials.code,
              materialTitle: materials.title,
              baseUnit: materials.unitOfMeasurement,
            })
            .from(manufacturedMaterialBoms)
            .innerJoin(materials, eq(manufacturedMaterialBoms.materialCode, materials.code))
            .where(inArray(manufacturedMaterialBoms.manufacturedMaterialCode, mmCodes));

    const componentsByMmCode = new Map<string, BoqMaterialLine[]>();
    for (const component of components) {
      const list = componentsByMmCode.get(component.manufacturedMaterialCode) ?? [];
      list.push(component);
      componentsByMmCode.set(component.manufacturedMaterialCode, list);
    }

    const materialCodes = [...new Set([...bomLines, ...components].map((line) => line.materialCode))];
    const conversionRows =
      materialCodes.length === 0
        ? []
        : await this.db.query.materialUnitConversions.findMany({
            where: inArray(materialUnitConversions.materialCode, materialCodes),
            columns: { materialCode: true, unit: true, conversionFactorToBase: true },
          });
    const conversionsByCode = new Map<string, UnitConversion[]>();
    for (const row of conversionRows) {
      const list = conversionsByCode.get(row.materialCode) ?? [];
      list.push({ unit: row.unit, conversionFactorToBase: Number(row.conversionFactorToBase) });
      conversionsByCode.set(row.materialCode, list);
    }

    const { groups, totals, contributingDimensionIds } = aggregateContractBoq({
      quantityByDimension,
      bomLines,
      componentsByMmCode,
      conversionsByCode,
      locale: getLocale(),
    });

    return {
      groups,
      totals,
      skipped: lines
        .filter((line) => !contributingDimensionIds.has(line.productDimensionId))
        .map((line) => ({
          contractItemId: line.id,
          title: line.title?.trim() || line.productTitle,
          productCode: line.productCode,
          reason: CONTRACT_BOQ_SKIP_REASONS.EMPTY_BOM,
        })),
    };
  }

  public async validateLegacyContract(dto: ValidateLegacyContractDto) {
    if (dto.contractId) await this.assertOpenLegacyContract(dto.contractId);
    await this.assertLegacyContractHeader(dto, dto.contractId);
    return { ok: true as const };
  }

  public async validateLegacyItems(dto: ValidateLegacyContractItemsDto) {
    await this.assertLegacyItemCatalog(dto.items);
    return { ok: true as const };
  }

  public async validateLegacyUnits(dto: ValidateLegacyContractUnitsDto | ValidateUpdateLegacyContractUnitsDto) {
    const existing = dto.contractId ? await this.loadOpenLegacyForUpdate(dto.contractId) : null;
    const { serials, supplierSerials } = await this.assertLegacyContractItems(dto.items);
    if (existing) {
      this.assertKeptUnitSerialsUnchanged(existing.items, dto.items as UpdateLegacyContractItemDto[]);
    }
    await this.assertSerialsAvailable(serials, supplierSerials, dto.contractId);
    return { ok: true as const };
  }

  public async createLegacy(dto: CreateLegacyContractDto, user: User) {
    await this.assertLegacyContractHeader(dto);
    const { dimensionById, productByCode, materialByCode, serials, supplierSerials } = await this.assertLegacyContractItems(
      dto.items,
    );
    await this.assertSerialsAvailable(serials, supplierSerials);

    const totalAmount = legacyTotalAmount(dto.items);

    return await this.db.transaction(async (tx) => {
      const [contract] = await tx
        .insert(contracts)
        .values({
          code: sql`DEFAULT`,
          customerId: dto.customerId,
          legacyNumber: dto.legacyNumber,
          legacyWorkOrderNumber: dto.legacyWorkOrderNumber,
          deliveryAddressId: null,
          deliveryTime: new Date(dto.deliveryTime),
          startedAt: new Date(dto.startedAt),
          createdAt: new Date(dto.createdAt),
          totalAmount,
          createdBy: user.id,
        })
        .returning();

      for (const item of dto.items) {
        if (isMaterialLine(item)) {
          const material = materialByCode.get(item.materialCode!);
          if (!material) {
            throw new NotFoundException(
              translate(`Material ${item.materialCode} does not exist.`, `المادة ${item.materialCode} غير موجودة.`),
            );
          }

          await tx.insert(contractItems).values({
            contractId: contract.id,
            itemType: LINE_ITEM_TYPES.MATERIAL,
            materialCode: item.materialCode!,
            unitOfMeasurementSelected: item.unitOfMeasurementSelected!,
            title: item.title ?? null,
            notes: item.notes ?? null,
            unitPrice: item.unitPrice ?? null,
            quantity: item.quantity,
            createdBy: user.id,
          });
          continue;
        }

        const dimension = dimensionById.get(item.productDimensionId!);
        if (!dimension) {
          throw new NotFoundException(
            translate(
              `Product dimension with ID ${item.productDimensionId} does not exist.`,
              `لا يوجد مقاس منتج بالمعرف ${item.productDimensionId}.`,
            ),
          );
        }
        const product = productByCode.get(dimension.productCode);
        const imported = product?.sourceType === PRODUCT_SOURCE_TYPES.IMPORTED;
        const units = item.units ?? [];

        const [insertedItem] = await tx
          .insert(contractItems)
          .values({
            contractId: contract.id,
            itemType: LINE_ITEM_TYPES.PRODUCT,
            productDimensionId: item.productDimensionId!,
            productCode: dimension.productCode,
            title: item.title ?? null,
            notes: item.notes ?? null,
            unitPrice: item.unitPrice ?? null,
            quantity: item.quantity,
            createdBy: user.id,
          })
          .returning();

        await tx.insert(productUnits).values(
          units.map((unit) => ({
            serialNumber: unit.serialNumber,
            supplierSerialNumber: imported ? unit.supplierSerialNumber : null,
            contractItemId: insertedItem.id,
            productionFinishedAt: unit.productionFinishedAt ? new Date(unit.productionFinishedAt) : null,
            createdBy: user.id,
          })),
        );
      }

      return contract;
    });
  }

  public async updateLegacy(id: string, dto: UpdateLegacyContractDto, user: User) {
    const existing = await this.loadOpenLegacyForUpdate(id);
    await this.assertLegacyContractHeader(dto, id);
    const { dimensionById, productByCode, materialByCode, serials, supplierSerials } = await this.assertLegacyContractItems(
      dto.items,
    );
    await this.assertSerialsAvailable(serials, supplierSerials, id);

    const existingItems = existing.items.filter((item) => item.cancelledAt == null);
    const existingItemById = new Map(existingItems.map((item) => [item.id, item]));
    const payloadItemIds = dto.items.map((item) => item.id).filter((itemId): itemId is string => !!itemId);
    this.assertUniqueIds(payloadItemIds, 'item');

    for (const item of dto.items) {
      if (!item.id) continue;
      const existingItem = existingItemById.get(item.id);
      if (!existingItem) {
        throw new BadRequestException(
          translate(
            `Contract review line ${item.id} does not belong to this contract review.`,
            `بند مراجعة العقد ${item.id} لا ينتمي إلى مراجعة العقد هذه.`,
          ),
        );
      }

      if (existingItem.itemType !== item.itemType) {
        throw new BadRequestException(
          translate(
            `Contract review line ${item.id} cannot change item type.`,
            `لا يمكن تغيير نوع بند مراجعة العقد ${item.id}.`,
          ),
        );
      }

      if (!isProductLine(item)) continue;

      const existingUnits = existingItem.productUnits.filter((unit) => unit.cancelledAt == null);
      const existingUnitById = new Map(existingUnits.map((unit) => [unit.id, unit]));
      const payloadUnitIds = (item.units ?? []).map((unit) => unit.id).filter((unitId): unitId is string => !!unitId);
      this.assertUniqueIds(payloadUnitIds, 'unit');

      for (const unit of item.units ?? []) {
        if (!unit.id) continue;
        if (!existingUnitById.has(unit.id)) {
          throw new BadRequestException(
            translate(
              `Product unit ${unit.id} must stay on its current contract review line.`,
              `يجب أن تبقى وحدة المنتج ${unit.id} على بند مراجعة العقد الحالي.`,
            ),
          );
        }
      }

      this.assertKeptUnitSerialsUnchanged([existingItem], [item]);
    }

    const keptItemIds = new Set(payloadItemIds);
    const removedItems = existingItems.filter((item) => !keptItemIds.has(item.id));
    const existingActiveUnits = existingItems.flatMap((item) =>
      item.productUnits
        .filter((unit) => unit.cancelledAt == null)
        .map((unit) => ({ ...unit, itemId: item.id, productCode: item.productCode })),
    );
    const keptUnitIds = new Set(
      dto.items.flatMap((item) => (item.units ?? []).map((unit) => unit.id).filter((unitId): unitId is string => !!unitId)),
    );
    const removedUnits = existingActiveUnits.filter((unit) => !keptUnitIds.has(unit.id));
    const cancelledUnitsOnRemovedItems = removedItems.flatMap((item) => {
      const existingItem = existingItemById.get(item.id);
      return (existingItem?.productUnits ?? [])
        .filter((unit) => unit.cancelledAt != null)
        .map((unit) => ({ ...unit, itemId: item.id, productCode: item.productCode }));
    });
    const unitsToDelete = [...removedUnits, ...cancelledUnitsOnRemovedItems];

    await this.assertLegacyUpdateUnblocked({
      contractId: id,
      dto,
      existingItemById,
      removedItems,
      removedUnits: unitsToDelete,
    });

    const orderedMaterialCodeChanges = orderKeptMaterialCodeChanges(dto.items, existingItemById);
    const materialCodeChangeIds = new Set(orderedMaterialCodeChanges.map((item) => item.id!));
    const totalAmount = legacyTotalAmount(dto.items);

    return await this.db.transaction(async (tx) => {
      const keptUnitsToUpdate: {
        id: string;
        productionFinishedAt: Date | null;
      }[] = [];

      for (const item of dto.items) {
        if (!item.id || !isProductLine(item)) continue;
        const existingItem = existingItemById.get(item.id)!;
        const existingUnits = existingItem.productUnits.filter((unit) => unit.cancelledAt == null);
        const existingUnitById = new Map(existingUnits.map((unit) => [unit.id, unit]));

        for (const unit of item.units ?? []) {
          if (!unit.id) continue;
          const existingUnit = existingUnitById.get(unit.id)!;
          const nextProductionFinishedAt = unit.productionFinishedAt ? new Date(unit.productionFinishedAt) : null;
          if (sameInstant(existingUnit.productionFinishedAt, nextProductionFinishedAt)) continue;
          keptUnitsToUpdate.push({
            id: unit.id,
            productionFinishedAt: nextProductionFinishedAt,
          });
        }
      }

      if (unitsToDelete.length > 0) {
        await tx.delete(productUnits).where(
          inArray(
            productUnits.id,
            unitsToDelete.map((unit) => unit.id),
          ),
        );
      }

      for (const unit of keptUnitsToUpdate) {
        await tx
          .update(productUnits)
          .set({
            productionFinishedAt: unit.productionFinishedAt,
          })
          .where(eq(productUnits.id, unit.id));
      }

      // Free material codes before kept-line reassignments (active-material unique index).
      if (removedItems.length > 0) {
        await tx.delete(contractItems).where(
          inArray(
            contractItems.id,
            removedItems.map((item) => item.id),
          ),
        );
      }

      for (const item of orderedMaterialCodeChanges) {
        await tx
          .update(contractItems)
          .set({
            materialCode: item.materialCode!,
            unitOfMeasurementSelected: item.unitOfMeasurementSelected!,
            title: item.title ?? null,
            notes: item.notes ?? null,
            unitPrice: item.unitPrice ?? null,
            quantity: item.quantity,
          })
          .where(eq(contractItems.id, item.id!));
      }

      for (const item of dto.items) {
        if (item.id && materialCodeChangeIds.has(item.id)) continue;

        if (isMaterialLine(item)) {
          const material = materialByCode.get(item.materialCode!);
          if (!material) {
            throw new NotFoundException(
              translate(`Material ${item.materialCode} does not exist.`, `المادة ${item.materialCode} غير موجودة.`),
            );
          }

          if (item.id) {
            const existingItem = existingItemById.get(item.id)!;
            const nextTitle = item.title ?? null;
            const nextNotes = item.notes ?? null;
            const nextPrice = item.unitPrice ?? null;
            const changed =
              existingItem.unitOfMeasurementSelected !== item.unitOfMeasurementSelected ||
              (existingItem.title ?? null) !== nextTitle ||
              (existingItem.notes ?? null) !== nextNotes ||
              toNullableNumber(existingItem.unitPrice) !== nextPrice ||
              toNumber(existingItem.quantity) !== item.quantity;
            if (changed) {
              await tx
                .update(contractItems)
                .set({
                  unitOfMeasurementSelected: item.unitOfMeasurementSelected!,
                  title: nextTitle,
                  notes: nextNotes,
                  unitPrice: nextPrice,
                  quantity: item.quantity,
                })
                .where(eq(contractItems.id, item.id));
            }
            continue;
          }

          await tx.insert(contractItems).values({
            contractId: existing.id,
            itemType: LINE_ITEM_TYPES.MATERIAL,
            materialCode: item.materialCode!,
            unitOfMeasurementSelected: item.unitOfMeasurementSelected!,
            title: item.title ?? null,
            notes: item.notes ?? null,
            unitPrice: item.unitPrice ?? null,
            quantity: item.quantity,
            createdBy: user.id,
          });
          continue;
        }

        const dimension = dimensionById.get(item.productDimensionId!);
        if (!dimension) {
          throw new NotFoundException(
            translate(
              `Product dimension with ID ${item.productDimensionId} does not exist.`,
              `لا يوجد مقاس منتج بالمعرف ${item.productDimensionId}.`,
            ),
          );
        }
        const product = productByCode.get(dimension.productCode);
        const imported = product?.sourceType === PRODUCT_SOURCE_TYPES.IMPORTED;
        const units = item.units ?? [];

        if (item.id) {
          const existingItem = existingItemById.get(item.id)!;
          const nextTitle = item.title ?? null;
          const nextNotes = item.notes ?? null;
          const nextPrice = item.unitPrice ?? null;
          const changed =
            existingItem.productDimensionId !== item.productDimensionId ||
            existingItem.productCode !== dimension.productCode ||
            (existingItem.title ?? null) !== nextTitle ||
            (existingItem.notes ?? null) !== nextNotes ||
            toNullableNumber(existingItem.unitPrice) !== nextPrice ||
            toNumber(existingItem.quantity) !== item.quantity;
          if (changed) {
            await tx
              .update(contractItems)
              .set({
                productDimensionId: item.productDimensionId!,
                productCode: dimension.productCode,
                title: nextTitle,
                notes: nextNotes,
                unitPrice: nextPrice,
                quantity: item.quantity,
              })
              .where(eq(contractItems.id, item.id));
          }

          const newUnits = units.filter((unit) => !unit.id);
          if (newUnits.length > 0) {
            await tx.insert(productUnits).values(
              newUnits.map((unit) => ({
                serialNumber: unit.serialNumber,
                supplierSerialNumber: imported ? unit.supplierSerialNumber : null,
                contractItemId: item.id!,
                productionFinishedAt: unit.productionFinishedAt ? new Date(unit.productionFinishedAt) : null,
                createdBy: user.id,
              })),
            );
          }
          continue;
        }

        const [insertedItem] = await tx
          .insert(contractItems)
          .values({
            contractId: existing.id,
            itemType: LINE_ITEM_TYPES.PRODUCT,
            productDimensionId: item.productDimensionId!,
            productCode: dimension.productCode,
            title: item.title ?? null,
            notes: item.notes ?? null,
            unitPrice: item.unitPrice ?? null,
            quantity: item.quantity,
            createdBy: user.id,
          })
          .returning();

        await tx.insert(productUnits).values(
          units.map((unit) => ({
            serialNumber: unit.serialNumber,
            supplierSerialNumber: imported ? unit.supplierSerialNumber : null,
            contractItemId: insertedItem.id,
            productionFinishedAt: unit.productionFinishedAt ? new Date(unit.productionFinishedAt) : null,
            createdBy: user.id,
          })),
        );
      }

      const [contract] = await tx
        .update(contracts)
        .set({
          customerId: dto.customerId,
          legacyNumber: dto.legacyNumber,
          legacyWorkOrderNumber: dto.legacyWorkOrderNumber,
          deliveryTime: new Date(dto.deliveryTime),
          startedAt: new Date(dto.startedAt),
          createdAt: new Date(dto.createdAt),
          totalAmount,
        })
        .where(eq(contracts.id, id))
        .returning();

      return contract;
    });
  }

  public async updateLegacyItem(id: string, itemId: string, dto: UpdateLegacyContractLineDto, user: User) {
    const existing = await this.loadOpenLegacyForUpdate(id);
    const existingItems = existing.items.filter((item) => item.cancelledAt == null);
    const existingItem = existingItems.find((item) => item.id === itemId);
    if (!existingItem) {
      throw new NotFoundException(
        translate(
          `Contract review line ${itemId} does not belong to this contract review.`,
          `بند مراجعة العقد ${itemId} لا ينتمي إلى مراجعة العقد هذه.`,
        ),
      );
    }

    if (existingItem.itemType !== dto.itemType) {
      throw new BadRequestException(
        translate(
          `Contract review line ${itemId} cannot change item type.`,
          `لا يمكن تغيير نوع بند مراجعة العقد ${itemId}.`,
        ),
      );
    }

    const item: UpdateLegacyContractItemDto = { ...dto, id: itemId };
    const { dimensionById, productByCode, materialByCode, serials, supplierSerials } = await this.assertLegacyContractItems([
      item,
    ]);

    if (isMaterialLine(item) && item.materialCode) {
      const repeated = existingItems.some(
        (row) => row.id !== itemId && row.itemType === LINE_ITEM_TYPES.MATERIAL && row.materialCode === item.materialCode,
      );
      if (repeated) {
        throw new BadRequestException(
          translate(
            `Material ${item.materialCode} is repeated in this contract review.`,
            `المادة ${item.materialCode} مكررة في مراجعة العقد هذه.`,
          ),
        );
      }
    }

    if (isProductLine(item)) {
      const existingUnits = existingItem.productUnits.filter((unit) => unit.cancelledAt == null);
      const existingUnitById = new Map(existingUnits.map((unit) => [unit.id, unit]));
      const payloadUnitIds = (item.units ?? []).map((unit) => unit.id).filter((unitId): unitId is string => !!unitId);
      this.assertUniqueIds(payloadUnitIds, 'unit');

      for (const unit of item.units ?? []) {
        if (!unit.id) continue;
        if (!existingUnitById.has(unit.id)) {
          throw new BadRequestException(
            translate(
              `Product unit ${unit.id} must stay on its current contract review line.`,
              `يجب أن تبقى وحدة المنتج ${unit.id} على بند مراجعة العقد الحالي.`,
            ),
          );
        }
      }

      this.assertKeptUnitSerialsUnchanged([existingItem], [item]);
      await this.assertSerialsAvailable(serials, supplierSerials, undefined, payloadUnitIds);

      if (existingItem.productDimensionId !== item.productDimensionId) {
        const currentProduct = existingItem.productCode
          ? await this.db.query.products.findFirst({
              where: eq(products.code, existingItem.productCode),
              columns: { sourceType: true },
            })
          : null;
        const nextDimension = dimensionById.get(item.productDimensionId!);
        const nextProduct = nextDimension ? productByCode.get(nextDimension.productCode) : null;
        if (currentProduct && nextProduct && currentProduct.sourceType !== nextProduct.sourceType) {
          throw new BadRequestException(
            translate(
              'The replacement product must keep the same source type.',
              'يجب أن يبقى للمنتج البديل نفس نوع المصدر.',
            ),
          );
        }
      }
    }

    const existingActiveUnits = existingItem.productUnits
      .filter((unit) => unit.cancelledAt == null)
      .map((unit) => ({ ...unit, itemId: existingItem.id, productCode: existingItem.productCode }));
    const keptUnitIds = new Set((item.units ?? []).map((unit) => unit.id).filter((unitId): unitId is string => !!unitId));
    const removedUnits = existingActiveUnits.filter((unit) => !keptUnitIds.has(unit.id));

    await this.assertLegacyItemUpdateUnblocked({
      contractId: id,
      item,
      existingItem,
      removedUnits,
    });

    const nextActiveItems = existingItems.map((row) =>
      row.id === itemId
        ? { quantity: item.quantity, unitPrice: item.unitPrice ?? null }
        : { quantity: toNumber(row.quantity), unitPrice: toNullableNumber(row.unitPrice) },
    );
    const totalAmount = legacyTotalAmount(nextActiveItems);

    return await this.db.transaction(async (tx) => {
      if (isProductLine(item)) {
        const existingUnits = existingItem.productUnits.filter((unit) => unit.cancelledAt == null);
        const existingUnitById = new Map(existingUnits.map((unit) => [unit.id, unit]));
        const keptUnitsToUpdate: { id: string; productionFinishedAt: Date | null }[] = [];

        for (const unit of item.units ?? []) {
          if (!unit.id) continue;
          const existingUnit = existingUnitById.get(unit.id)!;
          const nextProductionFinishedAt = unit.productionFinishedAt ? new Date(unit.productionFinishedAt) : null;
          if (sameInstant(existingUnit.productionFinishedAt, nextProductionFinishedAt)) continue;
          keptUnitsToUpdate.push({
            id: unit.id,
            productionFinishedAt: nextProductionFinishedAt,
          });
        }

        if (removedUnits.length > 0) {
          await tx.delete(productUnits).where(
            inArray(
              productUnits.id,
              removedUnits.map((unit) => unit.id),
            ),
          );
        }

        for (const unit of keptUnitsToUpdate) {
          await tx
            .update(productUnits)
            .set({
              productionFinishedAt: unit.productionFinishedAt,
            })
            .where(eq(productUnits.id, unit.id));
        }
      }

      if (isMaterialLine(item)) {
        const material = materialByCode.get(item.materialCode!);
        if (!material) {
          throw new NotFoundException(
            translate(`Material ${item.materialCode} does not exist.`, `المادة ${item.materialCode} غير موجودة.`),
          );
        }

        const nextTitle = item.title ?? null;
        const nextNotes = item.notes ?? null;
        const nextPrice = item.unitPrice ?? null;
        const changed =
          existingItem.materialCode !== item.materialCode ||
          existingItem.unitOfMeasurementSelected !== item.unitOfMeasurementSelected ||
          (existingItem.title ?? null) !== nextTitle ||
          (existingItem.notes ?? null) !== nextNotes ||
          toNullableNumber(existingItem.unitPrice) !== nextPrice ||
          toNumber(existingItem.quantity) !== item.quantity;
        if (changed) {
          await tx
            .update(contractItems)
            .set({
              materialCode: item.materialCode!,
              unitOfMeasurementSelected: item.unitOfMeasurementSelected!,
              title: nextTitle,
              notes: nextNotes,
              unitPrice: nextPrice,
              quantity: item.quantity,
            })
            .where(eq(contractItems.id, itemId));
        }
      } else {
        const dimension = dimensionById.get(item.productDimensionId!);
        if (!dimension) {
          throw new NotFoundException(
            translate(
              `Product dimension with ID ${item.productDimensionId} does not exist.`,
              `لا يوجد مقاس منتج بالمعرف ${item.productDimensionId}.`,
            ),
          );
        }
        const product = productByCode.get(dimension.productCode);
        const imported = product?.sourceType === PRODUCT_SOURCE_TYPES.IMPORTED;
        const units = item.units ?? [];
        const nextTitle = item.title ?? null;
        const nextNotes = item.notes ?? null;
        const nextPrice = item.unitPrice ?? null;
        const changed =
          existingItem.productDimensionId !== item.productDimensionId ||
          existingItem.productCode !== dimension.productCode ||
          (existingItem.title ?? null) !== nextTitle ||
          (existingItem.notes ?? null) !== nextNotes ||
          toNullableNumber(existingItem.unitPrice) !== nextPrice ||
          toNumber(existingItem.quantity) !== item.quantity;
        if (changed) {
          await tx
            .update(contractItems)
            .set({
              productDimensionId: item.productDimensionId!,
              productCode: dimension.productCode,
              title: nextTitle,
              notes: nextNotes,
              unitPrice: nextPrice,
              quantity: item.quantity,
            })
            .where(eq(contractItems.id, itemId));
        }

        const newUnits = units.filter((unit) => !unit.id);
        if (newUnits.length > 0) {
          await tx.insert(productUnits).values(
            newUnits.map((unit) => ({
              serialNumber: unit.serialNumber,
              supplierSerialNumber: imported ? unit.supplierSerialNumber : null,
              contractItemId: itemId,
              productionFinishedAt: unit.productionFinishedAt ? new Date(unit.productionFinishedAt) : null,
              createdBy: user.id,
            })),
          );
        }
      }

      const [contract] = await tx.update(contracts).set({ totalAmount }).where(eq(contracts.id, id)).returning();

      return contract;
    });
  }

  public async cancel(id: string, dto: CancelContractDto, user: User) {
    const existing = await this.db.query.contracts.findFirst({
      where: eq(contracts.id, id),
      columns: { id: true, startedAt: true, cancelledAt: true, completedAt: true },
    });

    if (!existing) {
      throw new NotFoundException(
        translate(`Contract review with ID ${id} does not exist.`, `لا توجد مراجعة عقد بالمعرف ${id}.`),
      );
    }
    if (existing.cancelledAt) {
      throw new ConflictException(translate('This contract review is already cancelled.', 'مراجعة العقد ملغاة بالفعل.'));
    }
    if (existing.completedAt) {
      throw new ConflictException(
        translate('A completed contract review cannot be cancelled.', 'لا يمكن إلغاء مراجعة عقد مكتملة.'),
      );
    }

    const now = new Date();
    // Keep cancelled_at >= started_at when the work order has not started yet.
    const cancelledAt = existing.startedAt && existing.startedAt > now ? existing.startedAt : now;

    return await this.db.transaction(async (tx) => {
      const [updated] = await tx
        .update(contracts)
        .set({
          cancelledAt,
          cancelledBy: user.id,
          cancellationReason: dto.cancellationReason,
          totalAmount: 0,
        })
        .where(and(eq(contracts.id, id), isNull(contracts.cancelledAt), isNull(contracts.completedAt)))
        .returning({ id: contracts.id });

      if (!updated) {
        throw new ConflictException(
          translate(
            'This contract review is no longer open and cannot be cancelled.',
            'مراجعة العقد لم تعد مفتوحة ولا يمكن إلغاؤها.',
          ),
        );
      }

      await tx
        .update(contractItems)
        .set({ cancelledAt })
        .where(and(eq(contractItems.contractId, id), isNull(contractItems.cancelledAt)));

      if (dto.cancelUnitsAndPlans) {
        const itemRows = await tx
          .select({ id: contractItems.id })
          .from(contractItems)
          .where(eq(contractItems.contractId, id));
        const itemIds = itemRows.map((row) => row.id);

        if (itemIds.length > 0) {
          const unitRows = await tx
            .select({ id: productUnits.id })
            .from(productUnits)
            .where(and(inArray(productUnits.contractItemId, itemIds), isNull(productUnits.cancelledAt)));
          const unitIds = unitRows.map((row) => row.id);

          if (unitIds.length > 0) {
            await tx.update(productUnits).set({ cancelledAt }).where(inArray(productUnits.id, unitIds));
            await tx
              .update(productionPlanItems)
              .set({ cancelledAt })
              .where(
                and(
                  inArray(productionPlanItems.productUnitId, unitIds),
                  isNull(productionPlanItems.cancelledAt),
                  isNull(productionPlanItems.completedAt),
                  isNull(productionPlanItems.carriedOverAt),
                ),
              );
          }
        }

        const batchRows = await tx
          .select({ id: productionPlanBatches.id })
          .from(productionPlanBatches)
          .where(eq(productionPlanBatches.contractId, id));
        const batchIds = batchRows.map((row) => row.id);

        if (batchIds.length > 0) {
          await tx
            .update(productionPlanMaterialItems)
            .set({
              cancelledQuantity: sql`${productionPlanMaterialItems.quantity} - ${productionPlanMaterialItems.completedQuantity} - ${productionPlanMaterialItems.carriedOverQuantity}`,
            })
            .where(
              and(
                inArray(productionPlanMaterialItems.batchId, batchIds),
                sql`${productionPlanMaterialItems.quantity} - ${productionPlanMaterialItems.completedQuantity} - ${productionPlanMaterialItems.cancelledQuantity} - ${productionPlanMaterialItems.carriedOverQuantity} > 0`,
              ),
            );
        }
      }

      return { id: updated.id };
    });
  }

  private async assertLegacyContractHeader(dto: ValidateLegacyContractDto, excludeContractId?: string) {
    const customer = await this.db.query.customers.findFirst({
      where: eq(customers.id, dto.customerId),
      columns: { id: true },
    });
    if (!customer) {
      throw new NotFoundException(
        translate(`Customer with ID ${dto.customerId} does not exist.`, `لا يوجد عميل بالمعرف ${dto.customerId}.`),
      );
    }

    const createdAt = new Date(dto.createdAt);
    const startedAt = new Date(dto.startedAt);
    const deliveryTime = new Date(dto.deliveryTime);
    if (Number.isNaN(createdAt.getTime()) || Number.isNaN(startedAt.getTime()) || Number.isNaN(deliveryTime.getTime())) {
      throw new BadRequestException(translate('One or more dates are invalid.', 'تاريخ واحد أو أكثر غير صالح.'));
    }
    if (startedAt < createdAt) {
      throw new BadRequestException(
        translate(
          'Work order start date cannot be earlier than the contract review date.',
          'لا يمكن أن يسبق تاريخ بدء أمر الشغل تاريخ مراجعة العقد.',
        ),
      );
    }
    if (deliveryTime < startedAt) {
      throw new BadRequestException(
        translate(
          'Delivery planned date cannot be earlier than the work order start date.',
          'لا يمكن أن يسبق تاريخ التسليم المخطط تاريخ بدء أمر الشغل.',
        ),
      );
    }

    const numberClashWhere = or(
      eq(contracts.legacyNumber, dto.legacyNumber),
      eq(contracts.legacyWorkOrderNumber, dto.legacyWorkOrderNumber),
    );
    const numberClashes = await this.db.query.contracts.findMany({
      where: excludeContractId ? and(numberClashWhere, ne(contracts.id, excludeContractId)) : numberClashWhere,
      columns: { legacyNumber: true, legacyWorkOrderNumber: true },
    });
    if (numberClashes.some((row) => row.legacyNumber === dto.legacyNumber)) {
      throw new ConflictException(
        translate(
          `Legacy contract review number ${dto.legacyNumber} is already used.`,
          `رقم مراجعة العقد ${dto.legacyNumber} مستخدم بالفعل.`,
        ),
      );
    }
    if (numberClashes.some((row) => row.legacyWorkOrderNumber === dto.legacyWorkOrderNumber)) {
      throw new ConflictException(
        translate(
          `Legacy work order number ${dto.legacyWorkOrderNumber} is already used.`,
          `رقم أمر الشغل ${dto.legacyWorkOrderNumber} مستخدم بالفعل.`,
        ),
      );
    }
  }

  private async loadLegacyItemProducts(dimensionIdsInput: string[]) {
    const dimensionIds = [...new Set(dimensionIdsInput)];
    if (dimensionIds.length === 0) {
      return { dimensionById: new Map<string, { id: string; productCode: string }>(), productByCode: new Map() };
    }

    const dimensions = await this.db.query.productDimensions.findMany({
      where: inArray(productDimensions.id, dimensionIds),
      columns: { id: true, productCode: true },
    });
    const dimensionById = new Map(dimensions.map((dimension) => [dimension.id, dimension]));

    for (const dimensionId of dimensionIds) {
      if (!dimensionById.has(dimensionId)) {
        throw new NotFoundException(
          translate(`Product dimension with ID ${dimensionId} does not exist.`, `لا يوجد مقاس منتج بالمعرف ${dimensionId}.`),
        );
      }
    }

    const productCodes = [...new Set(dimensions.map((dimension) => dimension.productCode))];
    const productRows =
      productCodes.length === 0
        ? []
        : await this.db.query.products.findMany({
            where: inArray(products.code, productCodes),
            columns: { code: true, sourceType: true, deletedAt: true },
          });
    const productByCode = new Map(productRows.map((product) => [product.code, product]));

    for (const dimension of dimensions) {
      const product = productByCode.get(dimension.productCode);
      if (!product || product.deletedAt) {
        throw new BadRequestException(
          translate(`Product ${dimension.productCode} is deleted.`, `المنتج ${dimension.productCode} محذوف.`),
        );
      }
    }

    return { dimensionById, productByCode };
  }

  private async loadLegacyItemMaterials(materialCodesInput: string[]) {
    const materialCodes = [...new Set(materialCodesInput)];
    if (materialCodes.length === 0) {
      return new Map<string, { code: string; unitOfMeasurement: MaterialUnit; unitConversions: UnitConversion[] }>();
    }

    const rows = await this.db.query.materials.findMany({
      where: inArray(materials.code, materialCodes),
      columns: { code: true, unitOfMeasurement: true, deletedAt: true },
      with: {
        unitConversions: { columns: { unit: true, conversionFactorToBase: true } },
      },
    });
    const materialByCode = new Map(
      rows.map((row) => [
        row.code,
        {
          code: row.code,
          unitOfMeasurement: row.unitOfMeasurement as MaterialUnit,
          deletedAt: row.deletedAt,
          unitConversions: (row.unitConversions ?? []).map((conversion) => ({
            unit: conversion.unit as MaterialUnit,
            conversionFactorToBase: Number(conversion.conversionFactorToBase),
          })),
        },
      ]),
    );

    for (const code of materialCodes) {
      const material = materialByCode.get(code);
      if (!material) {
        throw new NotFoundException(translate(`Material ${code} does not exist.`, `المادة ${code} غير موجودة.`));
      }
      if (material.deletedAt) {
        throw new BadRequestException(translate(`Material ${code} is deleted.`, `المادة ${code} محذوفة.`));
      }
    }

    return new Map(
      [...materialByCode.entries()].map(([code, material]) => [
        code,
        {
          code: material.code,
          unitOfMeasurement: material.unitOfMeasurement,
          unitConversions: material.unitConversions,
        },
      ]),
    );
  }

  private async assertLegacyItemCatalog(
    items: {
      itemType: LineItemType;
      productDimensionId?: string;
      materialCode?: string;
      unitOfMeasurementSelected?: MaterialUnit;
    }[],
  ) {
    const productDimensionIds = items
      .filter(isProductLine)
      .map((item) => item.productDimensionId!)
      .filter(Boolean);
    const materialItems = items
      .filter(isMaterialLine)
      .map((item) => ({
        materialCode: item.materialCode!,
        unitOfMeasurementSelected: item.unitOfMeasurementSelected!,
      }))
      .filter((item) => item.materialCode);

    await this.loadLegacyItemProducts(productDimensionIds);
    if (materialItems.length > 0) {
      const missingUnit = materialItems.find((item) => !item.unitOfMeasurementSelected);
      if (missingUnit) {
        throw new BadRequestException(
          translate(
            `Material ${missingUnit.materialCode} requires a unit of measurement.`,
            `المادة ${missingUnit.materialCode} تتطلب وحدة قياس.`,
          ),
        );
      }
      await this.materialUnitValidationService.assertValidSelectedUnits(materialItems);
    }

    const materialCodes = materialItems.map((item) => item.materialCode);
    const repeatedMaterial = firstDuplicate(materialCodes);
    if (repeatedMaterial) {
      throw new BadRequestException(
        translate(
          `Material ${repeatedMaterial} is repeated in this contract review.`,
          `المادة ${repeatedMaterial} مكررة في مراجعة العقد هذه.`,
        ),
      );
    }
  }

  private async assertLegacyContractItems(items: CreateLegacyContractItemDto[] | UpdateLegacyContractItemDto[]) {
    await this.assertLegacyItemCatalog(items);

    const productItems = items.filter(isProductLine);
    const materialItems = items.filter(isMaterialLine);

    const { dimensionById, productByCode } = await this.loadLegacyItemProducts(
      productItems.map((item) => item.productDimensionId!),
    );
    const materialByCode = await this.loadLegacyItemMaterials(materialItems.map((item) => item.materialCode!));

    const serials: string[] = [];
    const supplierSerials: string[] = [];

    items.forEach((item, index) => {
      const line = index + 1;

      if (isMaterialLine(item)) {
        if (!Number.isFinite(item.quantity) || item.quantity <= 0) {
          throw new BadRequestException(
            translate(`Line ${line} quantity must be positive.`, `كمية البند ${line} يجب أن تكون موجبة.`),
          );
        }
        return;
      }

      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new BadRequestException(
          translate(
            `Line ${line} quantity must be a positive whole number.`,
            `كمية البند ${line} يجب أن تكون عدداً صحيحاً موجباً.`,
          ),
        );
      }

      const units = item.units ?? [];
      if (units.length !== item.quantity) {
        throw new BadRequestException(
          translate(
            `Line ${line} must include one product unit for each unit of quantity.`,
            `يجب أن يتضمن البند ${line} وحدة منتج لكل وحدة من الكمية.`,
          ),
        );
      }

      const dimension = dimensionById.get(item.productDimensionId!)!;
      const product = productByCode.get(dimension.productCode)!;
      const imported = product.sourceType === PRODUCT_SOURCE_TYPES.IMPORTED;

      for (const unit of units) {
        serials.push(unit.serialNumber);
        if (imported) {
          if (!unit.supplierSerialNumber) {
            throw new BadRequestException(
              translate(
                `Supplier serial number is required for imported product ${product.code}.`,
                `الرقم التسلسلي للمورد مطلوب للمنتج المستورد ${product.code}.`,
              ),
            );
          }
          supplierSerials.push(unit.supplierSerialNumber);
        } else if (unit.supplierSerialNumber) {
          throw new BadRequestException(
            translate(
              'Supplier serial number applies only to imported products.',
              'الرقم التسلسلي للمورد يخص المنتجات المستوردة فقط.',
            ),
          );
        }
      }
    });

    const repeatedSerial = firstDuplicate(serials);
    if (repeatedSerial) {
      throw new BadRequestException(
        translate(
          `Serial number ${repeatedSerial} is repeated in this contract review.`,
          `الرقم التسلسلي ${repeatedSerial} مكرر في مراجعة العقد هذه.`,
        ),
      );
    }
    const repeatedSupplierSerial = firstDuplicate(supplierSerials);
    if (repeatedSupplierSerial) {
      throw new BadRequestException(
        translate(
          `Supplier serial number ${repeatedSupplierSerial} is repeated in this contract review.`,
          `الرقم التسلسلي للمورد ${repeatedSupplierSerial} مكرر في مراجعة العقد هذه.`,
        ),
      );
    }

    return { dimensionById, productByCode, materialByCode, serials, supplierSerials };
  }

  private async assertSerialsAvailable(
    serials: string[],
    supplierSerials: string[],
    excludeContractId?: string,
    excludeUnitIdsInput?: string[],
  ) {
    const excludeUnitIds =
      excludeUnitIdsInput ?? (excludeContractId ? await this.activeUnitIdsOfContract(excludeContractId) : []);
    const excludeOwn = excludeUnitIds.length > 0 ? notInArray(productUnits.id, excludeUnitIds) : undefined;

    if (serials.length > 0) {
      const takenSerials = await this.db.query.productUnits.findMany({
        where: excludeOwn
          ? and(inArray(productUnits.serialNumber, serials), excludeOwn)
          : inArray(productUnits.serialNumber, serials),
        columns: { serialNumber: true },
      });
      if (takenSerials.length > 0) {
        const serial = takenSerials[0].serialNumber;
        throw new ConflictException(
          translate(`Serial number ${serial} is already registered.`, `الرقم التسلسلي ${serial} مسجل بالفعل.`),
        );
      }
    }

    if (supplierSerials.length > 0) {
      const takenSupplierSerials = await this.db.query.productUnits.findMany({
        where: excludeOwn
          ? and(inArray(productUnits.supplierSerialNumber, supplierSerials), excludeOwn)
          : inArray(productUnits.supplierSerialNumber, supplierSerials),
        columns: { supplierSerialNumber: true },
      });
      const taken = takenSupplierSerials.find((row) => row.supplierSerialNumber);
      if (taken?.supplierSerialNumber) {
        throw new ConflictException(
          translate(
            `Supplier serial number ${taken.supplierSerialNumber} is already registered.`,
            `الرقم التسلسلي للمورد ${taken.supplierSerialNumber} مسجل بالفعل.`,
          ),
        );
      }
    }
  }

  private async assertOpenLegacyContract(id: string) {
    const contract = await this.db.query.contracts.findFirst({
      where: eq(contracts.id, id),
      columns: { id: true, legacyNumber: true, inquiryId: true, cancelledAt: true, completedAt: true },
    });
    if (!contract) {
      throw new NotFoundException(
        translate(`Contract review with ID ${id} does not exist.`, `لا توجد مراجعة عقد بالمعرف ${id}.`),
      );
    }
    this.assertContractIsOpenLegacy(contract);
    return contract;
  }

  private assertContractIsOpenLegacy(contract: {
    legacyNumber: string | null;
    inquiryId: string | null;
    cancelledAt: Date | null;
    completedAt: Date | null;
  }) {
    if (!contract.legacyNumber || contract.inquiryId || contract.cancelledAt || contract.completedAt) {
      throw new BadRequestException(
        translate(
          'Only open legacy contract reviews can be updated this way.',
          'يمكن تعديل مراجعات العقود المرحلية المفتوحة فقط بهذه الطريقة.',
        ),
      );
    }
  }

  private async loadOpenLegacyForUpdate(id: string) {
    const contract = await this.db.query.contracts.findFirst({
      where: eq(contracts.id, id),
      with: {
        items: {
          with: {
            productUnits: {
              columns: {
                id: true,
                serialNumber: true,
                supplierSerialNumber: true,
                productionFinishedAt: true,
                cancelledAt: true,
              },
            },
          },
        },
      },
    });
    if (!contract) {
      throw new NotFoundException(
        translate(`Contract review with ID ${id} does not exist.`, `لا توجد مراجعة عقد بالمعرف ${id}.`),
      );
    }
    this.assertContractIsOpenLegacy(contract);
    return contract;
  }

  private async activeUnitIdsOfContract(contractId: string) {
    const items = await this.db.query.contractItems.findMany({
      where: and(eq(contractItems.contractId, contractId), isNull(contractItems.cancelledAt)),
      columns: { id: true },
    });
    if (items.length === 0) return [];
    const units = await this.db.query.productUnits.findMany({
      where: and(
        inArray(
          productUnits.contractItemId,
          items.map((item) => item.id),
        ),
        isNull(productUnits.cancelledAt),
      ),
      columns: { id: true },
    });
    return units.map((unit) => unit.id);
  }

  private assertKeptUnitSerialsUnchanged(
    existingItems: {
      id: string;
      cancelledAt?: Date | null;
      productUnits: {
        id: string;
        serialNumber: string;
        supplierSerialNumber: string | null;
        cancelledAt: Date | null;
      }[];
    }[],
    items: UpdateLegacyContractItemDto[],
  ) {
    const existingItemById = new Map(
      existingItems.filter((item) => item.cancelledAt == null).map((item) => [item.id, item]),
    );

    for (const item of items) {
      if (!item.id || !isProductLine(item)) continue;
      const existingItem = existingItemById.get(item.id);
      if (!existingItem) continue;

      const existingUnitById = new Map(
        existingItem.productUnits.filter((unit) => unit.cancelledAt == null).map((unit) => [unit.id, unit]),
      );

      for (const unit of item.units ?? []) {
        if (!unit.id) continue;
        const existingUnit = existingUnitById.get(unit.id);
        if (!existingUnit) continue;

        if (existingUnit.serialNumber !== unit.serialNumber) {
          throw new BadRequestException(
            translate(
              `Serial number ${existingUnit.serialNumber} cannot be changed.`,
              `لا يمكن تغيير الرقم التسلسلي ${existingUnit.serialNumber}.`,
            ),
          );
        }

        if ((existingUnit.supplierSerialNumber ?? null) !== (unit.supplierSerialNumber ?? null)) {
          throw new BadRequestException(
            translate('Supplier serial number cannot be changed.', 'لا يمكن تغيير الرقم التسلسلي للمورد.'),
          );
        }
      }
    }
  }

  private assertUniqueIds(ids: string[], kind: 'item' | 'unit') {
    const repeated = firstDuplicate(ids);
    if (!repeated) return;
    if (kind === 'item') {
      throw new BadRequestException(
        translate(
          `Contract review line ${repeated} is repeated in the payload.`,
          `بند مراجعة العقد ${repeated} مكرر في البيانات المرسلة.`,
        ),
      );
    }
    throw new BadRequestException(
      translate(
        `Product unit ${repeated} is repeated in the payload.`,
        `وحدة المنتج ${repeated} مكررة في البيانات المرسلة.`,
      ),
    );
  }

  private async netIssuedByMaterial(contractId: string) {
    const rows = await this.db
      .select({
        materialCode: inventoryTransactionItems.materialCode,
        transactionType: inventoryTransactions.transactionType,
        quantity: inventoryTransactionItems.quantity,
        unitOfMeasurementSelected: inventoryTransactionItems.unitOfMeasurementSelected,
        baseUnit: materials.unitOfMeasurement,
      })
      .from(inventoryTransactionItems)
      .innerJoin(inventoryTransactions, eq(inventoryTransactionItems.transactionId, inventoryTransactions.id))
      .innerJoin(materials, eq(inventoryTransactionItems.materialCode, materials.code))
      .where(eq(inventoryTransactions.contractId, contractId));

    if (rows.length === 0) return new Map<string, number>();

    const codes = [...new Set(rows.map((row) => row.materialCode))];
    const conversionRows = await this.db.query.materialUnitConversions.findMany({
      where: inArray(materialUnitConversions.materialCode, codes),
      columns: { materialCode: true, unit: true, conversionFactorToBase: true },
    });

    const conversionsByCode = new Map<string, UnitConversion[]>();
    for (const row of conversionRows) {
      const list = conversionsByCode.get(row.materialCode) ?? [];
      list.push({
        unit: row.unit as MaterialUnit,
        conversionFactorToBase: Number(row.conversionFactorToBase),
      });
      conversionsByCode.set(row.materialCode, list);
    }

    const net = new Map<string, number>();
    for (const row of rows) {
      const factor = resolveConversionFactor(
        row.unitOfMeasurementSelected as MaterialUnit,
        row.baseUnit as MaterialUnit,
        conversionsByCode.get(row.materialCode) ?? [],
      );
      const baseQty = toBaseQuantity(Number(row.quantity), factor);
      const signed =
        row.transactionType === INVENTORY_TRANSACTION_TYPES.RETURN
          ? -baseQty
          : row.transactionType === INVENTORY_TRANSACTION_TYPES.ISSUE
            ? baseQty
            : 0;
      net.set(row.materialCode, (net.get(row.materialCode) ?? 0) + signed);
    }
    return net;
  }

  private async assertLegacyUpdateUnblocked({
    contractId,
    dto,
    existingItemById,
    removedItems,
    removedUnits,
  }: {
    contractId: string;
    dto: UpdateLegacyContractDto;
    existingItemById: Map<
      string,
      {
        id: string;
        itemType: LineItemType;
        productCode: string | null;
        productDimensionId: string | null;
        materialCode: string | null;
        unitOfMeasurementSelected: MaterialUnit | null;
        quantity: string | number;
        productUnits: { id: string; serialNumber: string; cancelledAt: Date | null }[];
      }
    >;
    removedItems: {
      id: string;
      itemType: LineItemType;
      productCode: string | null;
      materialCode: string | null;
    }[];
    removedUnits: { id: string; serialNumber: string; itemId: string }[];
  }) {
    const removedUnitIds = removedUnits.map((unit) => unit.id);
    const dimensionChangeItemIds = dto.items
      .filter(
        (item) =>
          item.id && isProductLine(item) && existingItemById.get(item.id)?.productDimensionId !== item.productDimensionId,
      )
      .map((item) => item.id!);
    const materialIdentityChangeItemIds = dto.items
      .filter((item) => item.id && isMaterialLine(item) && existingItemById.get(item.id)?.materialCode !== item.materialCode)
      .map((item) => item.id!);
    const dimensionChangeUnitIds = dimensionChangeItemIds.flatMap((itemId) =>
      (existingItemById.get(itemId)?.productUnits ?? []).filter((unit) => unit.cancelledAt == null).map((unit) => unit.id),
    );

    const referencedUnitIds = await this.referencedProductUnitIds([...removedUnitIds, ...dimensionChangeUnitIds]);
    const referencedItemIds = await this.referencedContractItemIds([
      ...removedItems.map((item) => item.id),
      ...dimensionChangeItemIds,
      ...materialIdentityChangeItemIds,
    ]);

    for (const unit of removedUnits) {
      if (referencedUnitIds.has(unit.id)) {
        throw new ConflictException(
          translate(
            `Serial number ${unit.serialNumber} cannot be removed because it is used in a later workflow.`,
            `لا يمكن حذف الرقم التسلسلي ${unit.serialNumber} لأنه مستخدم في إجراء لاحق.`,
          ),
        );
      }
    }

    for (const item of removedItems) {
      if (referencedItemIds.has(item.id)) {
        throw new ConflictException(
          translate(
            `Line ${lineLabel(item)} cannot be removed because it is used in a later workflow.`,
            `لا يمكن حذف البند ${lineLabel(item)} لأنه مستخدم في إجراء لاحق.`,
          ),
        );
      }
    }

    for (const item of dto.items) {
      if (!item.id) continue;
      if (!dimensionChangeItemIds.includes(item.id)) continue;
      const existingItem = existingItemById.get(item.id);
      if (!existingItem) continue;
      const lineUnits = existingItem.productUnits.filter((unit) => unit.cancelledAt == null);
      const unitBlocked = lineUnits.some((unit) => referencedUnitIds.has(unit.id));
      if (unitBlocked || referencedItemIds.has(item.id)) {
        throw new ConflictException(
          translate(
            `Line ${lineLabel(existingItem)} cannot change dimension because it is used in a later workflow.`,
            `لا يمكن تغيير مقاس البند ${lineLabel(existingItem)} لأنه مستخدم في إجراء لاحق.`,
          ),
        );
      }
    }

    for (const itemId of materialIdentityChangeItemIds) {
      if (referencedItemIds.has(itemId)) {
        const existingItem = existingItemById.get(itemId)!;
        throw new ConflictException(
          translate(
            `Line ${lineLabel(existingItem)} cannot change material because it is used in a later workflow.`,
            `لا يمكن تغيير مادة البند ${lineLabel(existingItem)} لأنها مستخدمة في إجراء لاحق.`,
          ),
        );
      }
    }

    const netIssued = await this.netIssuedByMaterial(contractId);
    const materialByCode = await this.loadLegacyItemMaterials(
      [
        ...dto.items.filter(isMaterialLine).map((item) => item.materialCode!),
        ...[...existingItemById.values()]
          .filter((item) => item.itemType === LINE_ITEM_TYPES.MATERIAL && item.materialCode)
          .map((item) => item.materialCode!),
      ].filter(Boolean),
    );

    for (const item of removedItems) {
      if (item.itemType !== LINE_ITEM_TYPES.MATERIAL || !item.materialCode) continue;
      const issued = netIssued.get(item.materialCode) ?? 0;
      if (issued > 0) {
        throw new ConflictException(
          translate(
            `Line ${lineLabel(item)} cannot be removed while ${issued} base units are still issued.`,
            `لا يمكن حذف البند ${lineLabel(item)} بينما ما زال ${issued} من وحدات الأساس مصروفاً.`,
          ),
        );
      }
    }

    for (const item of dto.items) {
      if (!item.id || !isMaterialLine(item) || !item.materialCode) continue;
      const existingItem = existingItemById.get(item.id);
      if (!existingItem?.materialCode) continue;

      if (existingItem.materialCode !== item.materialCode) {
        const issuedOld = netIssued.get(existingItem.materialCode) ?? 0;
        if (issuedOld > 0) {
          throw new ConflictException(
            translate(
              `Line ${lineLabel(existingItem)} cannot change material while ${issuedOld} base units are still issued.`,
              `لا يمكن تغيير مادة البند ${lineLabel(existingItem)} بينما ما زال ${issuedOld} من وحدات الأساس مصروفاً.`,
            ),
          );
        }
      }

      const material = materialByCode.get(item.materialCode);
      if (!material) continue;
      const factor = resolveConversionFactor(
        item.unitOfMeasurementSelected!,
        material.unitOfMeasurement,
        material.unitConversions,
      );
      const orderedBase = toBaseQuantity(item.quantity, factor);
      const issued = netIssued.get(item.materialCode) ?? 0;
      if (orderedBase + 1e-9 < issued) {
        throw new ConflictException(
          translate(
            `Line ${lineLabel(item)} quantity cannot go below the ${issued} base units already issued.`,
            `لا يمكن أن تقل كمية البند ${lineLabel(item)} عن ${issued} من وحدات الأساس المصروفة بالفعل.`,
          ),
        );
      }
    }
  }

  private async assertLegacyItemUpdateUnblocked({
    contractId,
    item,
    existingItem,
    removedUnits,
  }: {
    contractId: string;
    item: UpdateLegacyContractItemDto;
    existingItem: {
      id: string;
      itemType: LineItemType;
      productCode: string | null;
      materialCode: string | null;
      unitOfMeasurementSelected: MaterialUnit | null;
      quantity: string | number;
    };
    removedUnits: { id: string; serialNumber: string; itemId: string }[];
  }) {
    const referencedUnitIds = await this.referencedProductUnitIds(removedUnits.map((unit) => unit.id));
    for (const unit of removedUnits) {
      if (referencedUnitIds.has(unit.id)) {
        throw new ConflictException(
          translate(
            `Serial number ${unit.serialNumber} cannot be removed because it is used in a later workflow.`,
            `لا يمكن حذف الرقم التسلسلي ${unit.serialNumber} لأنه مستخدم في إجراء لاحق.`,
          ),
        );
      }
    }

    if (!isMaterialLine(item) || !item.materialCode || !existingItem.materialCode) return;

    const materialIdentityChanged = existingItem.materialCode !== item.materialCode;
    if (materialIdentityChanged) {
      const referencedItemIds = await this.referencedContractItemIds([existingItem.id]);
      if (referencedItemIds.has(existingItem.id)) {
        throw new ConflictException(
          translate(
            `Line ${lineLabel(existingItem)} cannot change material because it is used in a later workflow.`,
            `لا يمكن تغيير مادة البند ${lineLabel(existingItem)} لأنها مستخدمة في إجراء لاحق.`,
          ),
        );
      }
    }

    const netIssued = await this.netIssuedByMaterial(contractId);
    const materialByCode = await this.loadLegacyItemMaterials(
      [item.materialCode, existingItem.materialCode].filter(Boolean),
    );

    if (materialIdentityChanged) {
      const issuedOld = netIssued.get(existingItem.materialCode) ?? 0;
      if (issuedOld > 0) {
        throw new ConflictException(
          translate(
            `Line ${lineLabel(existingItem)} cannot change material while ${issuedOld} base units are still issued.`,
            `لا يمكن تغيير مادة البند ${lineLabel(existingItem)} بينما ما زال ${issuedOld} من وحدات الأساس مصروفاً.`,
          ),
        );
      }
    }

    const material = materialByCode.get(item.materialCode);
    if (!material) return;
    const factor = resolveConversionFactor(
      item.unitOfMeasurementSelected!,
      material.unitOfMeasurement,
      material.unitConversions,
    );
    const orderedBase = toBaseQuantity(item.quantity, factor);
    const issued = netIssued.get(item.materialCode) ?? 0;
    if (orderedBase + 1e-9 < issued) {
      throw new ConflictException(
        translate(
          `Line ${lineLabel(item)} quantity cannot go below the ${issued} base units already issued.`,
          `لا يمكن أن تقل كمية البند ${lineLabel(item)} عن ${issued} من وحدات الأساس المصروفة بالفعل.`,
        ),
      );
    }
  }

  private async referencedProductUnitIds(unitIds: string[]) {
    const found = new Set<string>();
    if (unitIds.length === 0) return found;

    const [plans, deliveries, installations, receptions, receipts, maintenance] = await Promise.all([
      this.db
        .select({ id: productionPlanItems.productUnitId })
        .from(productionPlanItems)
        .where(inArray(productionPlanItems.productUnitId, unitIds)),
      this.db
        .select({ id: deliveryItems.productUnitId })
        .from(deliveryItems)
        .where(inArray(deliveryItems.productUnitId, unitIds)),
      this.db
        .select({ id: installationItems.productUnitId })
        .from(installationItems)
        .where(inArray(installationItems.productUnitId, unitIds)),
      this.db
        .select({ id: customerReceptionItems.productUnitId })
        .from(customerReceptionItems)
        .where(inArray(customerReceptionItems.productUnitId, unitIds)),
      this.db
        .select({ id: productPurchaseReceiptItems.productUnitId })
        .from(productPurchaseReceiptItems)
        .where(inArray(productPurchaseReceiptItems.productUnitId, unitIds)),
      this.db
        .select({ id: maintenanceOrderItems.productUnitId })
        .from(maintenanceOrderItems)
        .where(inArray(maintenanceOrderItems.productUnitId, unitIds)),
    ]);

    for (const row of [...plans, ...deliveries, ...installations, ...receptions, ...receipts, ...maintenance]) {
      found.add(row.id);
    }
    return found;
  }

  private async referencedContractItemIds(itemIds: string[]) {
    const found = new Set<string>();
    if (itemIds.length === 0) return found;

    const [requisitions, purchaseOrders, materialDeliveries, materialReceptions, planMaterialItems] = await Promise.all([
      this.db
        .select({ id: materialPurchaseRequisitionItemContractItems.contractItemId })
        .from(materialPurchaseRequisitionItemContractItems)
        .where(inArray(materialPurchaseRequisitionItemContractItems.contractItemId, itemIds)),
      this.db
        .select({ id: productPurchaseOrderItems.contractItemId })
        .from(productPurchaseOrderItems)
        .where(inArray(productPurchaseOrderItems.contractItemId, itemIds)),
      this.db
        .select({ id: deliveryMaterialItems.contractItemId })
        .from(deliveryMaterialItems)
        .where(inArray(deliveryMaterialItems.contractItemId, itemIds)),
      this.db
        .select({ id: customerReceptionMaterialItems.contractItemId })
        .from(customerReceptionMaterialItems)
        .where(inArray(customerReceptionMaterialItems.contractItemId, itemIds)),
      this.db
        .select({ id: productionPlanMaterialItems.contractItemId })
        .from(productionPlanMaterialItems)
        .where(inArray(productionPlanMaterialItems.contractItemId, itemIds)),
    ]);

    for (const row of [
      ...requisitions,
      ...purchaseOrders,
      ...materialDeliveries,
      ...materialReceptions,
      ...planMaterialItems,
    ]) {
      found.add(row.id);
    }
    return found;
  }

  /**
   * Reception progress per material contract line, in that line's `unitOfMeasurementSelected`.
   * Cap is the contract line quantity (v1; not net issued / delivery).
   */
  private async getReceptionQuantityProgressByContractItemId(
    materialItems: {
      id: string;
      quantity: string | number;
      unitOfMeasurementSelected: MaterialUnit;
      material: {
        unitOfMeasurement: MaterialUnit;
        unitConversions: { unit: MaterialUnit; conversionFactorToBase: number }[];
      };
    }[],
  ) {
    const progress = new Map<string, { quantityReceived: number; quantityRemaining: number }>();
    const contractItemIds = materialItems.map((item) => item.id);

    for (const item of materialItems) {
      progress.set(item.id, { quantityReceived: 0, quantityRemaining: Number(item.quantity) });
    }

    if (contractItemIds.length === 0) return progress;

    const receptionItems = await this.db.query.customerReceptionMaterialItems.findMany({
      where: inArray(customerReceptionMaterialItems.contractItemId, contractItemIds),
      columns: {
        id: true,
        contractItemId: true,
        unitOfMeasurementSelected: true,
        quantity: true,
      },
    });

    const receptionItemIds = receptionItems.map((row) => row.id);
    const returnItems =
      receptionItemIds.length === 0
        ? []
        : await this.db
            .select({
              customerReceptionMaterialItemId: customerReturnMaterialItems.customerReceptionMaterialItemId,
              quantity: customerReturnMaterialItems.quantity,
              unitOfMeasurementSelected: customerReturnMaterialItems.unitOfMeasurementSelected,
            })
            .from(customerReturnMaterialItems)
            .where(inArray(customerReturnMaterialItems.customerReceptionMaterialItemId, receptionItemIds));

    const itemById = new Map(materialItems.map((item) => [item.id, item]));
    const receptionItemById = new Map(receptionItems.map((row) => [row.id, row]));
    const receivedBaseById = new Map<string, number>();

    for (const row of receptionItems) {
      const item = itemById.get(row.contractItemId);
      if (!item) continue;

      const factor = resolveConversionFactor(
        row.unitOfMeasurementSelected as MaterialUnit,
        item.material.unitOfMeasurement,
        item.material.unitConversions,
      );
      receivedBaseById.set(
        row.contractItemId,
        (receivedBaseById.get(row.contractItemId) ?? 0) + toBaseQuantity(Number(row.quantity), factor),
      );
    }

    for (const row of returnItems) {
      const receptionItem = receptionItemById.get(row.customerReceptionMaterialItemId);
      if (!receptionItem) continue;
      const item = itemById.get(receptionItem.contractItemId);
      if (!item) continue;

      const factor = resolveConversionFactor(
        row.unitOfMeasurementSelected as MaterialUnit,
        item.material.unitOfMeasurement,
        item.material.unitConversions,
      );
      receivedBaseById.set(
        receptionItem.contractItemId,
        (receivedBaseById.get(receptionItem.contractItemId) ?? 0) - toBaseQuantity(Number(row.quantity), factor),
      );
    }

    for (const item of materialItems) {
      const lineFactor = resolveConversionFactor(
        item.unitOfMeasurementSelected,
        item.material.unitOfMeasurement,
        item.material.unitConversions,
      );
      const orderedBase = toBaseQuantity(Number(item.quantity), lineFactor);
      const receivedBase = Math.max(0, receivedBaseById.get(item.id) ?? 0);
      const remainingBase = Math.max(0, orderedBase - receivedBase);

      progress.set(item.id, {
        quantityReceived: lineFactor === 0 ? receivedBase : receivedBase / lineFactor,
        quantityRemaining: lineFactor === 0 ? remainingBase : remainingBase / lineFactor,
      });
    }

    return progress;
  }

  private statusCondition(status: string | undefined): SQL | undefined {
    if (!status) return undefined;
    if (status === 'open') return and(isNull(contracts.completedAt), isNull(contracts.cancelledAt));
    if (status === 'completed') return isNotNull(contracts.completedAt);
    if (status === 'cancelled') return isNotNull(contracts.cancelledAt);
    throw new BadRequestException(translate('Unknown contract review status.', 'حالة مراجعة العقد غير معروفة.'));
  }
}
