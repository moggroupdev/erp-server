import { and, desc, eq, ilike, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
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
  customerReceptionItems,
  customerReceptionMaterialItems,
  customerReceptions,
  customerReturnItems,
  customerReturnMaterialItems,
  customerReturns,
  deliveries,
  deliveryItems,
  installations,
  installationItems,
  materials,
  materialUnitConversions,
  productDimensions,
  products,
  productUnits,
} from 'src/database/schema';
import { LINE_ITEM_TYPES } from 'src/utils/constants';
import { resolveConversionFactor, toBaseQuantity } from 'src/utils/helpers/unit-conversion';
import { translate } from 'src/utils/i18n/translate';
import { MaterialUnitValidationService } from 'src/utils/services/material-unit-validation.service';
import { QueryBuilderService } from 'src/utils/services/query-builder.service';
import { type MaterialUnit, type QueryParams, type User } from 'src/utils/types';
import { CreateCustomerReturnDto } from './dto/create-customer-return.dto';
import { CreateCustomerReturnMaterialItemDto } from './dto/create-customer-return-material-item.dto';
import { CreateCustomerReturnProductItemDto } from './dto/create-customer-return-product-item.dto';
import { UpdateCustomerReturnDto } from './dto/update-customer-return.dto';

const USER_COLUMNS = { id: true, name: true } as const;
const CUSTOMER_COLUMNS = { id: true, code: true, name: true } as const;
const CONTRACT_COLUMNS = { id: true, code: true, legacyNumber: true } as const;

const QTY_EPSILON = 1e-9;

type Tx = Parameters<Parameters<DrizzleDB['transaction']>[0]>[0];

type UnitConversion = { unit: MaterialUnit; conversionFactorToBase: number };

type ContractWithCustomer = {
  id: string;
  code: string;
  legacyNumber: string | null;
  customer: { id: string; code: string; name: string };
};

function toNumber(value: string | number): number {
  return Number(value);
}

function toNullableNumber(value: string | number | null): number | null {
  return value == null ? null : Number(value);
}

@Injectable()
export class CustomerReturnsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly queryBuilderService: QueryBuilderService,
    private readonly materialUnitValidationService: MaterialUnitValidationService,
  ) {}

  public async list(queryParams: QueryParams) {
    const { keyword, ...filterParams } = queryParams;
    const additionalConditions: SQL[] = [];

    if (typeof keyword === 'string' && keyword.trim()) {
      const trimmed = keyword.trim();
      additionalConditions.push(
        or(ilike(customerReturns.code, `%${trimmed}%`), ilike(customerReturns.notes, `%${trimmed}%`))!,
      );
    }

    const result = await this.queryBuilderService.execute(customerReturns, filterParams, {
      filtering: true,
      fieldLimiting: true,
      sorting: true,
      pagination: true,
      additionalConditions,
      joinFilters: {
        customerId: {
          localColumn: customerReturns.contractId,
          relatedIdColumn: contracts.id,
          relatedTable: contracts,
          relatedFilterColumn: contracts.customerId,
        },
      },
      withRelations: {
        contract: {
          columns: CONTRACT_COLUMNS,
          with: {
            customer: { columns: CUSTOMER_COLUMNS },
          },
        },
        createdBy: { columns: USER_COLUMNS },
      },
    });

    return {
      ...result,
      data: result.data.map((row) => {
        const contract = row.contract as ContractWithCustomer | undefined;
        if (!contract?.customer) {
          throw new NotFoundException(
            translate(
              `Contract on customer return ${String(row.code ?? row.id)} is missing.`,
              `مراجعة العقد في سند الارتجاع ${String(row.code ?? row.id)} غير موجودة.`,
            ),
          );
        }

        return {
          ...row,
          contract: { id: contract.id, code: contract.code, legacyNumber: contract.legacyNumber },
          customer: contract.customer,
        };
      }),
    };
  }

  public async getReturnable(contractId: string, excludeReturnId: string | null) {
    const contract = await this.db.query.contracts.findFirst({
      where: eq(contracts.id, contractId),
      columns: { id: true },
    });
    if (!contract) {
      throw new NotFoundException(
        translate(`Contract review with ID ${contractId} does not exist.`, `لا توجد مراجعة عقد بالمعرف ${contractId}.`),
      );
    }

    const productRows = await this.db
      .select({
        customerReceptionItemId: customerReceptionItems.id,
        productUnitId: customerReceptionItems.productUnitId,
        receptionId: customerReceptions.id,
        receptionCode: customerReceptions.code,
        receptionLegacyNumber: customerReceptions.legacyNumber,
        receivedAt: customerReceptions.receivedAt,
        serialNumber: productUnits.serialNumber,
        supplierSerialNumber: productUnits.supplierSerialNumber,
        contractItemId: contractItems.id,
        title: contractItems.title,
        productCode: products.code,
        productTitle: products.title,
        dimensionId: productDimensions.id,
        length: productDimensions.length,
        depth: productDimensions.depth,
        diameter: productDimensions.diameter,
        height: productDimensions.height,
        returnItemId: customerReturnItems.id,
        returnId: customerReturnItems.customerReturnId,
      })
      .from(customerReceptionItems)
      .innerJoin(customerReceptions, eq(customerReceptionItems.customerReceptionId, customerReceptions.id))
      .innerJoin(productUnits, eq(customerReceptionItems.productUnitId, productUnits.id))
      .innerJoin(contractItems, eq(productUnits.contractItemId, contractItems.id))
      .innerJoin(products, eq(contractItems.productCode, products.code))
      .innerJoin(productDimensions, eq(contractItems.productDimensionId, productDimensions.id))
      .leftJoin(customerReturnItems, eq(customerReturnItems.customerReceptionItemId, customerReceptionItems.id))
      .where(eq(customerReceptions.contractId, contractId));

    const materialRows = await this.db
      .select({
        customerReceptionMaterialItemId: customerReceptionMaterialItems.id,
        receptionId: customerReceptions.id,
        receptionCode: customerReceptions.code,
        receptionLegacyNumber: customerReceptions.legacyNumber,
        receivedAt: customerReceptions.receivedAt,
        contractItemId: customerReceptionMaterialItems.contractItemId,
        quantity: customerReceptionMaterialItems.quantity,
        unitOfMeasurementSelected: customerReceptionMaterialItems.unitOfMeasurementSelected,
        title: contractItems.title,
        materialCode: materials.code,
        materialTitle: materials.title,
        materialType: materials.materialType,
        baseUnit: materials.unitOfMeasurement,
      })
      .from(customerReceptionMaterialItems)
      .innerJoin(
        customerReceptions,
        eq(customerReceptionMaterialItems.customerReceptionId, customerReceptions.id),
      )
      .innerJoin(contractItems, eq(customerReceptionMaterialItems.contractItemId, contractItems.id))
      .innerJoin(materials, eq(contractItems.materialCode, materials.code))
      .where(eq(customerReceptions.contractId, contractId));

    const returnedBase = await this.getReturnedBaseByReceptionMaterialItemId(
      materialRows.map((row) => row.customerReceptionMaterialItemId),
      excludeReturnId,
    );
    const conversionsByMaterial = await this.loadConversionsByMaterial(
      [...new Set(materialRows.map((row) => row.materialCode))],
    );

    return {
      items: productRows
        .filter((row) => row.returnItemId == null || (excludeReturnId != null && row.returnId === excludeReturnId))
        .map((row) => ({
          customerReceptionItemId: row.customerReceptionItemId,
          productUnitId: row.productUnitId,
          reception: {
            id: row.receptionId,
            code: row.receptionCode,
            legacyNumber: row.receptionLegacyNumber,
            receivedAt: row.receivedAt,
          },
          contractItemId: row.contractItemId,
          title: row.title,
          serialNumber: row.serialNumber,
          supplierSerialNumber: row.supplierSerialNumber,
          product: { code: row.productCode, title: row.productTitle },
          productDimension: {
            id: row.dimensionId,
            length: toNullableNumber(row.length),
            depth: toNullableNumber(row.depth),
            diameter: toNullableNumber(row.diameter),
            height: toNumber(row.height),
          },
        })),
      materialItems: materialRows
        .map((row) => {
          const conversions = conversionsByMaterial.get(row.materialCode) ?? [];
          const factor = resolveConversionFactor(
            row.unitOfMeasurementSelected as MaterialUnit,
            row.baseUnit as MaterialUnit,
            conversions,
          );
          const receivedBase = toBaseQuantity(Number(row.quantity), factor);
          const remainingBase = Math.max(0, receivedBase - (returnedBase.get(row.customerReceptionMaterialItemId) ?? 0));
          const remaining = factor === 0 ? remainingBase : remainingBase / factor;
          return {
            customerReceptionMaterialItemId: row.customerReceptionMaterialItemId,
            reception: {
              id: row.receptionId,
              code: row.receptionCode,
              legacyNumber: row.receptionLegacyNumber,
              receivedAt: row.receivedAt,
            },
            contractItemId: row.contractItemId,
            title: row.title,
            receivedQuantity: Number(row.quantity),
            remainingQuantity: remaining,
            unitOfMeasurementSelected: row.unitOfMeasurementSelected,
            material: {
              code: row.materialCode,
              title: row.materialTitle,
              unitOfMeasurement: row.baseUnit,
              materialType: row.materialType,
              unitConversions: conversions,
            },
          };
        })
        .filter((row) => row.remainingQuantity > QTY_EPSILON),
    };
  }

  public async get(id: string) {
    const customerReturn = await this.db.query.customerReturns.findFirst({
      where: eq(customerReturns.id, id),
      with: {
        contract: {
          columns: CONTRACT_COLUMNS,
          with: {
            customer: { columns: CUSTOMER_COLUMNS },
          },
        },
        createdBy: { columns: USER_COLUMNS },
        items: {
          columns: { id: true, notes: true, customerReceptionItemId: true },
        },
        materialItems: {
          columns: {
            id: true,
            quantity: true,
            unitOfMeasurementSelected: true,
            notes: true,
            customerReceptionMaterialItemId: true,
          },
        },
      },
    });

    if (!customerReturn) {
      throw new NotFoundException(
        translate(`Customer return with ID ${id} does not exist.`, `لا يوجد ارتجاع عميل بالمعرف ${id}.`),
      );
    }

    const receptionItemIds = customerReturn.items.map((item) => item.customerReceptionItemId);
    const productByReceptionItemId = new Map<
      string,
      {
        productUnitId: string;
        reception: { id: string; code: string; legacyNumber: string | null; receivedAt: Date };
        contractItemId: string;
        title: string | null;
        serialNumber: string;
        supplierSerialNumber: string | null;
        product: { code: string; title: string };
        productDimension: {
          id: string;
          length: number | null;
          depth: number | null;
          diameter: number | null;
          height: number;
        };
      }
    >();

    if (receptionItemIds.length > 0) {
      const unitRows = await this.db
        .select({
          customerReceptionItemId: customerReceptionItems.id,
          productUnitId: productUnits.id,
          receptionId: customerReceptions.id,
          receptionCode: customerReceptions.code,
          receptionLegacyNumber: customerReceptions.legacyNumber,
          receivedAt: customerReceptions.receivedAt,
          contractItemId: contractItems.id,
          title: contractItems.title,
          serialNumber: productUnits.serialNumber,
          supplierSerialNumber: productUnits.supplierSerialNumber,
          productCode: products.code,
          productTitle: products.title,
          dimensionId: productDimensions.id,
          length: productDimensions.length,
          depth: productDimensions.depth,
          diameter: productDimensions.diameter,
          height: productDimensions.height,
        })
        .from(customerReceptionItems)
        .innerJoin(customerReceptions, eq(customerReceptionItems.customerReceptionId, customerReceptions.id))
        .innerJoin(productUnits, eq(customerReceptionItems.productUnitId, productUnits.id))
        .innerJoin(contractItems, eq(productUnits.contractItemId, contractItems.id))
        .innerJoin(products, eq(contractItems.productCode, products.code))
        .innerJoin(productDimensions, eq(contractItems.productDimensionId, productDimensions.id))
        .where(inArray(customerReceptionItems.id, receptionItemIds));

      for (const row of unitRows) {
        productByReceptionItemId.set(row.customerReceptionItemId, {
          productUnitId: row.productUnitId,
          reception: {
            id: row.receptionId,
            code: row.receptionCode,
            legacyNumber: row.receptionLegacyNumber,
            receivedAt: row.receivedAt,
          },
          contractItemId: row.contractItemId,
          title: row.title,
          serialNumber: row.serialNumber,
          supplierSerialNumber: row.supplierSerialNumber,
          product: { code: row.productCode, title: row.productTitle },
          productDimension: {
            id: row.dimensionId,
            length: toNullableNumber(row.length),
            depth: toNullableNumber(row.depth),
            diameter: toNullableNumber(row.diameter),
            height: toNumber(row.height),
          },
        });
      }
    }

    const receptionMaterialItemIds = customerReturn.materialItems.map((item) => item.customerReceptionMaterialItemId);
    const materialByReceptionItemId = new Map<
      string,
      {
        reception: { id: string; code: string; legacyNumber: string | null; receivedAt: Date };
        contractItemId: string;
        title: string | null;
        material: {
          code: string;
          title: string;
          unitOfMeasurement: string;
          materialType: string;
        };
      }
    >();

    if (receptionMaterialItemIds.length > 0) {
      const materialRows = await this.db
        .select({
          customerReceptionMaterialItemId: customerReceptionMaterialItems.id,
          receptionId: customerReceptions.id,
          receptionCode: customerReceptions.code,
          receptionLegacyNumber: customerReceptions.legacyNumber,
          receivedAt: customerReceptions.receivedAt,
          contractItemId: contractItems.id,
          title: contractItems.title,
          materialCode: materials.code,
          materialTitle: materials.title,
          unitOfMeasurement: materials.unitOfMeasurement,
          materialType: materials.materialType,
        })
        .from(customerReceptionMaterialItems)
        .innerJoin(
          customerReceptions,
          eq(customerReceptionMaterialItems.customerReceptionId, customerReceptions.id),
        )
        .innerJoin(contractItems, eq(customerReceptionMaterialItems.contractItemId, contractItems.id))
        .innerJoin(materials, eq(contractItems.materialCode, materials.code))
        .where(inArray(customerReceptionMaterialItems.id, receptionMaterialItemIds));

      for (const row of materialRows) {
        materialByReceptionItemId.set(row.customerReceptionMaterialItemId, {
          reception: {
            id: row.receptionId,
            code: row.receptionCode,
            legacyNumber: row.receptionLegacyNumber,
            receivedAt: row.receivedAt,
          },
          contractItemId: row.contractItemId,
          title: row.title,
          material: {
            code: row.materialCode,
            title: row.materialTitle,
            unitOfMeasurement: row.unitOfMeasurement,
            materialType: row.materialType,
          },
        });
      }
    }

    return {
      id: customerReturn.id,
      code: customerReturn.code,
      contractId: customerReturn.contractId,
      returnedAt: customerReturn.returnedAt,
      notes: customerReturn.notes,
      createdAt: customerReturn.createdAt,
      createdBy: customerReturn.createdBy,
      contract: {
        id: customerReturn.contract.id,
        code: customerReturn.contract.code,
        legacyNumber: customerReturn.contract.legacyNumber,
      },
      customer: customerReturn.contract.customer,
      items: customerReturn.items.map((item) => {
        const unit = productByReceptionItemId.get(item.customerReceptionItemId);
        if (!unit) {
          throw new NotFoundException(
            translate(
              `Reception line ${item.customerReceptionItemId} on return ${customerReturn.code} is missing.`,
              `بند الاستلام ${item.customerReceptionItemId} في الارتجاع ${customerReturn.code} غير موجود.`,
            ),
          );
        }

        return {
          id: item.id,
          notes: item.notes,
          customerReceptionItemId: item.customerReceptionItemId,
          productUnitId: unit.productUnitId,
          reception: unit.reception,
          contractItemId: unit.contractItemId,
          title: unit.title,
          serialNumber: unit.serialNumber,
          supplierSerialNumber: unit.supplierSerialNumber,
          product: unit.product,
          productDimension: unit.productDimension,
        };
      }),
      materialItems: customerReturn.materialItems.map((item) => {
        const line = materialByReceptionItemId.get(item.customerReceptionMaterialItemId);
        if (!line) {
          throw new NotFoundException(
            translate(
              `Reception material line ${item.customerReceptionMaterialItemId} on return ${customerReturn.code} is missing.`,
              `بند مادة الاستلام ${item.customerReceptionMaterialItemId} في الارتجاع ${customerReturn.code} غير موجود.`,
            ),
          );
        }

        return {
          id: item.id,
          quantity: toNumber(item.quantity),
          unitOfMeasurementSelected: item.unitOfMeasurementSelected,
          notes: item.notes,
          customerReceptionMaterialItemId: item.customerReceptionMaterialItemId,
          reception: line.reception,
          contractItemId: line.contractItemId,
          title: line.title,
          material: line.material,
        };
      }),
    };
  }

  public async create(createDto: CreateCustomerReturnDto, user: User) {
    const items = createDto.items ?? [];
    const materialItems = createDto.materialItems ?? [];
    this.assertHasLines(items, materialItems);
    this.assertNoDuplicateProductLines(items.map((item) => item.customerReceptionItemId));
    this.assertNoDuplicateMaterialLines(materialItems.map((item) => item.customerReceptionMaterialItemId));

    const contract = await this.loadContract(createDto.contractId);
    const returnedAt = new Date(createDto.returnedAt);
    const prepared = await this.prepareLines({
      contractId: contract.id,
      returnedAt,
      items,
      materialItems,
      excludeReturnId: null,
    });

    const returnId = await this.db.transaction(async (tx) => {
      await this.lockUnits(
        tx,
        prepared.productItems.map((item) => item.productUnitId),
      );

      const [created] = await tx
        .insert(customerReturns)
        .values({
          code: sql`DEFAULT`,
          contractId: contract.id,
          returnedAt,
          notes: createDto.notes ?? null,
          createdBy: user.id,
        })
        .returning();

      if (prepared.productItems.length > 0) {
        await tx.insert(customerReturnItems).values(
          prepared.productItems.map((item) => ({
            customerReturnId: created.id,
            customerReceptionItemId: item.customerReceptionItemId,
            notes: item.notes,
          })),
        );
      }

      if (prepared.materialItems.length > 0) {
        await tx.insert(customerReturnMaterialItems).values(
          prepared.materialItems.map((item) => ({
            customerReturnId: created.id,
            customerReceptionMaterialItemId: item.customerReceptionMaterialItemId,
            quantity: item.quantity,
            unitOfMeasurementSelected: item.unitOfMeasurementSelected,
            notes: item.notes,
          })),
        );
      }

      await this.clearUnitCaches(
        tx,
        prepared.productItems.map((item) => item.productUnitId),
      );
      await this.reopenCompletedContract(tx, contract.id);

      return created.id;
    });

    return this.get(returnId);
  }

  public async update(id: string, updateDto: UpdateCustomerReturnDto) {
    const items = updateDto.items ?? [];
    const materialItems = updateDto.materialItems ?? [];
    this.assertHasLines(items, materialItems);
    this.assertNoDuplicateProductLines(items.map((item) => item.customerReceptionItemId));
    this.assertNoDuplicateMaterialLines(materialItems.map((item) => item.customerReceptionMaterialItemId));

    const existing = await this.db.query.customerReturns.findFirst({
      where: eq(customerReturns.id, id),
      columns: { id: true, contractId: true, returnedAt: true, notes: true },
      with: {
        items: { columns: { id: true, customerReceptionItemId: true, notes: true } },
        materialItems: {
          columns: {
            id: true,
            customerReceptionMaterialItemId: true,
            quantity: true,
            unitOfMeasurementSelected: true,
            notes: true,
          },
        },
      },
    });

    if (!existing) {
      throw new NotFoundException(
        translate(`Customer return with ID ${id} does not exist.`, `لا يوجد ارتجاع عميل بالمعرف ${id}.`),
      );
    }

    await this.loadContract(existing.contractId);
    const returnedAt = new Date(updateDto.returnedAt);
    const prepared = await this.prepareLines({
      contractId: existing.contractId,
      returnedAt,
      items,
      materialItems,
      excludeReturnId: existing.id,
    });

    const nextReceptionItemIds = new Set(prepared.productItems.map((item) => item.customerReceptionItemId));
    const removedReceptionItemIds = existing.items
      .map((item) => item.customerReceptionItemId)
      .filter((receptionItemId) => !nextReceptionItemIds.has(receptionItemId));

    await this.assertReturnUpdateKeepsLaterHandover(existing.id, existing.contractId, prepared, existing);

    await this.db.transaction(async (tx) => {
      const unitIds = [
        ...prepared.productItems.map((item) => item.productUnitId),
        ...(await this.productUnitIdsForReceptionItems(removedReceptionItemIds)),
      ];
      await this.lockUnits(tx, unitIds);

      await tx
        .update(customerReturns)
        .set({
          returnedAt,
          notes: updateDto.notes ?? null,
        })
        .where(eq(customerReturns.id, existing.id));

      await this.replaceProductItems(tx, existing.id, existing.items, prepared.productItems);
      await this.replaceMaterialItems(tx, existing.id, existing.materialItems, prepared.materialItems);

      const addedReceptionItemIds = prepared.productItems
        .map((item) => item.customerReceptionItemId)
        .filter((receptionItemId) => !existing.items.some((row) => row.customerReceptionItemId === receptionItemId));
      const addedUnitIds = prepared.productItems
        .filter((item) => addedReceptionItemIds.includes(item.customerReceptionItemId))
        .map((item) => item.productUnitId);

      await this.clearUnitCaches(tx, addedUnitIds);
      await this.restoreUnitCaches(tx, removedReceptionItemIds);
      await this.reopenCompletedContract(tx, existing.contractId);
    });

    return this.get(existing.id);
  }

  private assertHasLines(
    items: CreateCustomerReturnProductItemDto[],
    materialItems: CreateCustomerReturnMaterialItemDto[],
  ) {
    if (items.length === 0 && materialItems.length === 0) {
      throw new BadRequestException(
        translate(
          'A return voucher must include at least one product unit or material quantity.',
          'يجب أن يتضمن سند الارتجاع وحدة منتج واحدة أو كمية مادة واحدة على الأقل.',
        ),
      );
    }
  }

  private assertNoDuplicateProductLines(receptionItemIds: string[]) {
    if (new Set(receptionItemIds).size !== receptionItemIds.length) {
      throw new BadRequestException(
        translate('Duplicate reception product lines are not allowed.', 'لا يُسمح بتكرار بنود وحدات الاستلام.'),
      );
    }
  }

  private assertNoDuplicateMaterialLines(receptionMaterialItemIds: string[]) {
    if (new Set(receptionMaterialItemIds).size !== receptionMaterialItemIds.length) {
      throw new BadRequestException(
        translate(
          'Duplicate reception material lines are not allowed on the same return.',
          'لا يُسمح بتكرار بنود مواد الاستلام على نفس سند الارتجاع.',
        ),
      );
    }
  }

  private async loadContract(contractId: string) {
    const contract = await this.db.query.contracts.findFirst({
      where: eq(contracts.id, contractId),
      columns: { id: true },
    });

    if (!contract) {
      throw new NotFoundException(
        translate(`Contract review with ID ${contractId} does not exist.`, `لا توجد مراجعة عقد بالمعرف ${contractId}.`),
      );
    }

    return contract;
  }

  private async prepareLines(args: {
    contractId: string;
    returnedAt: Date;
    items: CreateCustomerReturnProductItemDto[];
    materialItems: CreateCustomerReturnMaterialItemDto[];
    excludeReturnId: string | null;
  }) {
    const productItems = await this.prepareProductItems(
      args.contractId,
      args.returnedAt,
      args.items,
      args.excludeReturnId,
    );
    const materialItems = await this.prepareMaterialItems(
      args.contractId,
      args.returnedAt,
      args.materialItems,
      args.excludeReturnId,
    );

    return { productItems, materialItems };
  }

  private async prepareProductItems(
    contractId: string,
    returnedAt: Date,
    items: CreateCustomerReturnProductItemDto[],
    excludeReturnId: string | null,
  ) {
    if (items.length === 0) return [];

    const receptionItemIds = items.map((item) => item.customerReceptionItemId);
    const rows = await this.db
      .select({
        customerReceptionItemId: customerReceptionItems.id,
        productUnitId: customerReceptionItems.productUnitId,
        contractId: customerReceptions.contractId,
        receivedAt: customerReceptions.receivedAt,
        cancelledAt: productUnits.cancelledAt,
        customerReceivedAt: productUnits.customerReceivedAt,
        returnId: customerReturnItems.customerReturnId,
      })
      .from(customerReceptionItems)
      .innerJoin(customerReceptions, eq(customerReceptionItems.customerReceptionId, customerReceptions.id))
      .innerJoin(productUnits, eq(customerReceptionItems.productUnitId, productUnits.id))
      .leftJoin(customerReturnItems, eq(customerReturnItems.customerReceptionItemId, customerReceptionItems.id))
      .where(inArray(customerReceptionItems.id, receptionItemIds));

    const rowById = new Map(rows.map((row) => [row.customerReceptionItemId, row]));

    for (const item of items) {
      const row = rowById.get(item.customerReceptionItemId);
      if (!row) {
        throw new NotFoundException(
          translate(
            `Reception product line ${item.customerReceptionItemId} does not exist.`,
            `بند وحدة الاستلام ${item.customerReceptionItemId} غير موجود.`,
          ),
        );
      }
      if (row.contractId !== contractId) {
        throw new BadRequestException(
          translate(
            `Reception product line ${item.customerReceptionItemId} does not belong to the selected contract review.`,
            `بند وحدة الاستلام ${item.customerReceptionItemId} لا ينتمي إلى مراجعة العقد المحددة.`,
          ),
        );
      }
      if (row.cancelledAt) {
        throw new BadRequestException(
          translate(
            `Product unit on reception line ${item.customerReceptionItemId} is cancelled.`,
            `وحدة المنتج في بند الاستلام ${item.customerReceptionItemId} ملغاة.`,
          ),
        );
      }
      if (returnedAt.getTime() < row.receivedAt.getTime()) {
        throw new BadRequestException(
          translate(
            'Return date cannot be before the parent reception date.',
            'تاريخ الارتجاع لا يمكن أن يسبق تاريخ سند الاستلام الأصلي.',
          ),
        );
      }
      const alreadyReturned = row.returnId != null && row.returnId !== excludeReturnId;
      if (alreadyReturned) {
        throw new ConflictException(
          translate(
            `Reception product line ${item.customerReceptionItemId} is already returned.`,
            `بند وحدة الاستلام ${item.customerReceptionItemId} مُرتجع بالفعل.`,
          ),
        );
      }
      const keepingOwnReturn = excludeReturnId != null && row.returnId === excludeReturnId;
      if (!keepingOwnReturn && !row.customerReceivedAt) {
        throw new BadRequestException(
          translate(
            `Product unit on reception line ${item.customerReceptionItemId} is not currently received.`,
            `وحدة المنتج في بند الاستلام ${item.customerReceptionItemId} غير مستلمة حالياً.`,
          ),
        );
      }
    }

    return items.map((item) => ({
      customerReceptionItemId: item.customerReceptionItemId,
      productUnitId: rowById.get(item.customerReceptionItemId)!.productUnitId,
      notes: item.notes ?? null,
    }));
  }

  private async prepareMaterialItems(
    contractId: string,
    returnedAt: Date,
    items: CreateCustomerReturnMaterialItemDto[],
    excludeReturnId: string | null,
  ) {
    if (items.length === 0) return [];

    const receptionMaterialItemIds = items.map((item) => item.customerReceptionMaterialItemId);
    const rows = await this.db
      .select({
        customerReceptionMaterialItemId: customerReceptionMaterialItems.id,
        contractId: customerReceptions.contractId,
        receivedAt: customerReceptions.receivedAt,
        contractItemId: customerReceptionMaterialItems.contractItemId,
        quantity: customerReceptionMaterialItems.quantity,
        unitOfMeasurementSelected: customerReceptionMaterialItems.unitOfMeasurementSelected,
        itemType: contractItems.itemType,
        cancelledAt: contractItems.cancelledAt,
        materialCode: contractItems.materialCode,
        baseUnit: materials.unitOfMeasurement,
      })
      .from(customerReceptionMaterialItems)
      .innerJoin(
        customerReceptions,
        eq(customerReceptionMaterialItems.customerReceptionId, customerReceptions.id),
      )
      .innerJoin(contractItems, eq(customerReceptionMaterialItems.contractItemId, contractItems.id))
      .innerJoin(materials, eq(contractItems.materialCode, materials.code))
      .where(inArray(customerReceptionMaterialItems.id, receptionMaterialItemIds));

    const rowById = new Map(rows.map((row) => [row.customerReceptionMaterialItemId, row]));

    for (const item of items) {
      const row = rowById.get(item.customerReceptionMaterialItemId);
      if (!row) {
        throw new NotFoundException(
          translate(
            `Reception material line ${item.customerReceptionMaterialItemId} does not exist.`,
            `بند مادة الاستلام ${item.customerReceptionMaterialItemId} غير موجود.`,
          ),
        );
      }
      if (row.contractId !== contractId) {
        throw new BadRequestException(
          translate(
            `Reception material line ${item.customerReceptionMaterialItemId} does not belong to the selected contract review.`,
            `بند مادة الاستلام ${item.customerReceptionMaterialItemId} لا ينتمي إلى مراجعة العقد المحددة.`,
          ),
        );
      }
      if (row.itemType !== LINE_ITEM_TYPES.MATERIAL || !row.materialCode) {
        throw new BadRequestException(
          translate(
            `Reception material line ${item.customerReceptionMaterialItemId} is not a material line.`,
            `بند مادة الاستلام ${item.customerReceptionMaterialItemId} ليس بند مادة.`,
          ),
        );
      }
      if (row.cancelledAt) {
        throw new BadRequestException(
          translate(
            `Contract line on reception material item ${item.customerReceptionMaterialItemId} is cancelled.`,
            `بند مراجعة العقد في بند مادة الاستلام ${item.customerReceptionMaterialItemId} ملغى.`,
          ),
        );
      }
      if (returnedAt.getTime() < row.receivedAt.getTime()) {
        throw new BadRequestException(
          translate(
            'Return date cannot be before the parent reception date.',
            'تاريخ الارتجاع لا يمكن أن يسبق تاريخ سند الاستلام الأصلي.',
          ),
        );
      }
    }

    await this.materialUnitValidationService.assertValidSelectedUnits(
      items.map((item) => {
        const row = rowById.get(item.customerReceptionMaterialItemId)!;
        return {
          materialCode: row.materialCode!,
          unitOfMeasurementSelected: item.unitOfMeasurementSelected,
        };
      }),
    );

    const conversionsByMaterial = await this.loadConversionsByMaterial([
      ...new Set(rows.map((row) => row.materialCode).filter((code): code is string => Boolean(code))),
    ]);
    const returnedBase = await this.getReturnedBaseByReceptionMaterialItemId(
      receptionMaterialItemIds,
      excludeReturnId,
    );

    for (const item of items) {
      const row = rowById.get(item.customerReceptionMaterialItemId)!;
      const conversions = conversionsByMaterial.get(row.materialCode!) ?? [];
      const receivedFactor = resolveConversionFactor(
        row.unitOfMeasurementSelected as MaterialUnit,
        row.baseUnit as MaterialUnit,
        conversions,
      );
      const incomingFactor = resolveConversionFactor(
        item.unitOfMeasurementSelected,
        row.baseUnit as MaterialUnit,
        conversions,
      );
      const receivedBase = toBaseQuantity(Number(row.quantity), receivedFactor);
      const previousBase = returnedBase.get(item.customerReceptionMaterialItemId) ?? 0;
      const incomingBase = toBaseQuantity(Number(item.quantity), incomingFactor);

      if (previousBase + incomingBase > receivedBase + QTY_EPSILON) {
        throw new BadRequestException(
          translate(
            `Returned quantity for reception material line ${item.customerReceptionMaterialItemId} exceeds the remaining received quantity.`,
            `الكمية المرتجعة لبند مادة الاستلام ${item.customerReceptionMaterialItemId} تتجاوز الكمية المستلمة المتبقية.`,
          ),
        );
      }
    }

    return items.map((item) => ({
      customerReceptionMaterialItemId: item.customerReceptionMaterialItemId,
      quantity: Number(item.quantity),
      unitOfMeasurementSelected: item.unitOfMeasurementSelected,
      notes: item.notes ?? null,
    }));
  }

  private async assertReturnUpdateKeepsLaterHandover(
    returnId: string,
    contractId: string,
    prepared: {
      productItems: { customerReceptionItemId: string; productUnitId: string }[];
      materialItems: { customerReceptionMaterialItemId: string; quantity: number; unitOfMeasurementSelected: MaterialUnit }[];
    },
    existing: {
      items: { customerReceptionItemId: string }[];
      materialItems: {
        customerReceptionMaterialItemId: string;
        quantity: string | number;
        unitOfMeasurementSelected: MaterialUnit | string;
      }[];
    },
  ) {
    const nextProductIds = new Set(prepared.productItems.map((item) => item.customerReceptionItemId));
    const removedProductIds = existing.items
      .map((item) => item.customerReceptionItemId)
      .filter((id) => !nextProductIds.has(id));

    if (removedProductIds.length > 0) {
      const removedRows = await this.db
        .select({
          receptionItemId: customerReceptionItems.id,
          productUnitId: customerReceptionItems.productUnitId,
          customerReceivedAt: productUnits.customerReceivedAt,
        })
        .from(customerReceptionItems)
        .innerJoin(productUnits, eq(customerReceptionItems.productUnitId, productUnits.id))
        .where(inArray(customerReceptionItems.id, removedProductIds));

      for (const row of removedRows) {
        if (row.customerReceivedAt) {
          throw new ConflictException(
            translate(
              `Cannot remove return of reception line ${row.receptionItemId} because the unit was received again.`,
              `لا يمكن حذف ارتجاع بند الاستلام ${row.receptionItemId} لأن الوحدة استُلمت مرة أخرى.`,
            ),
          );
        }
      }
    }

    const nextMaterialById = new Map(
      prepared.materialItems.map((item) => [item.customerReceptionMaterialItemId, item]),
    );
    const materialIds = [
      ...new Set([
        ...existing.materialItems.map((item) => item.customerReceptionMaterialItemId),
        ...prepared.materialItems.map((item) => item.customerReceptionMaterialItemId),
      ]),
    ];
    if (materialIds.length === 0) return;

    const receptionMaterialRows = await this.db
      .select({
        id: customerReceptionMaterialItems.id,
        contractItemId: customerReceptionMaterialItems.contractItemId,
      })
      .from(customerReceptionMaterialItems)
      .where(inArray(customerReceptionMaterialItems.id, materialIds));

    const contractItemIds = [...new Set(receptionMaterialRows.map((row) => row.contractItemId))];
    const lineRows = await this.db.query.contractItems.findMany({
      where: inArray(contractItems.id, contractItemIds),
      columns: { id: true, quantity: true, unitOfMeasurementSelected: true, materialCode: true },
      with: {
        material: {
          columns: { unitOfMeasurement: true },
          with: { unitConversions: { columns: { unit: true, conversionFactorToBase: true } } },
        },
      },
    });

    const receivedBase = await this.getReceivedBaseByContractItemId(contractItemIds);
    const returnedBase = await this.getReturnedBaseByContractItemId(contractItemIds, returnId);

    for (const line of lineRows) {
      if (!line.material || !line.unitOfMeasurementSelected || !line.materialCode) continue;
      const conversions: UnitConversion[] = (line.material.unitConversions ?? []).map((conversion) => ({
        unit: conversion.unit as MaterialUnit,
        conversionFactorToBase: Number(conversion.conversionFactorToBase),
      }));
      const orderedBase = toBaseQuantity(
        Number(line.quantity),
        resolveConversionFactor(
          line.unitOfMeasurementSelected as MaterialUnit,
          line.material.unitOfMeasurement as MaterialUnit,
          conversions,
        ),
      );

      let nextReturnedBase = returnedBase.get(line.id) ?? 0;
      for (const receptionRow of receptionMaterialRows.filter((row) => row.contractItemId === line.id)) {
        const next = nextMaterialById.get(receptionRow.id);
        if (!next) continue;
        nextReturnedBase += toBaseQuantity(
          next.quantity,
          resolveConversionFactor(
            next.unitOfMeasurementSelected,
            line.material.unitOfMeasurement as MaterialUnit,
            conversions,
          ),
        );
      }

      const netReceived = (receivedBase.get(line.id) ?? 0) - nextReturnedBase;
      if (netReceived > orderedBase + QTY_EPSILON) {
        throw new ConflictException(
          translate(
            `Cannot reduce this return because later receptions would exceed the contract quantity on line ${line.id}.`,
            `لا يمكن تقليل هذا الارتجاع لأن استلامات لاحقة ستتجاوز كمية العقد في البند ${line.id}.`,
          ),
        );
      }
    }

    void contractId;
  }

  private async getReturnedBaseByReceptionMaterialItemId(ids: string[], excludeReturnId: string | null) {
    const returnedBase = new Map<string, number>();
    if (ids.length === 0) return returnedBase;

    const conditions: SQL[] = [inArray(customerReturnMaterialItems.customerReceptionMaterialItemId, ids)];
    if (excludeReturnId) {
      conditions.push(ne(customerReturnMaterialItems.customerReturnId, excludeReturnId));
    }

    const rows = await this.db
      .select({
        customerReceptionMaterialItemId: customerReturnMaterialItems.customerReceptionMaterialItemId,
        quantity: customerReturnMaterialItems.quantity,
        unitOfMeasurementSelected: customerReturnMaterialItems.unitOfMeasurementSelected,
        materialCode: contractItems.materialCode,
        baseUnit: materials.unitOfMeasurement,
      })
      .from(customerReturnMaterialItems)
      .innerJoin(
        customerReceptionMaterialItems,
        eq(customerReturnMaterialItems.customerReceptionMaterialItemId, customerReceptionMaterialItems.id),
      )
      .innerJoin(contractItems, eq(customerReceptionMaterialItems.contractItemId, contractItems.id))
      .innerJoin(materials, eq(contractItems.materialCode, materials.code))
      .where(and(...conditions));

    const conversionsByMaterial = await this.loadConversionsByMaterial(
      [...new Set(rows.map((row) => row.materialCode).filter((code): code is string => Boolean(code)))],
    );

    for (const row of rows) {
      if (!row.materialCode) continue;
      const factor = resolveConversionFactor(
        row.unitOfMeasurementSelected as MaterialUnit,
        row.baseUnit as MaterialUnit,
        conversionsByMaterial.get(row.materialCode) ?? [],
      );
      returnedBase.set(
        row.customerReceptionMaterialItemId,
        (returnedBase.get(row.customerReceptionMaterialItemId) ?? 0) + toBaseQuantity(Number(row.quantity), factor),
      );
    }

    return returnedBase;
  }

  private async getReceivedBaseByContractItemId(contractItemIds: string[]) {
    const receivedBase = new Map<string, number>();
    if (contractItemIds.length === 0) return receivedBase;

    const rows = await this.db
      .select({
        contractItemId: customerReceptionMaterialItems.contractItemId,
        quantity: customerReceptionMaterialItems.quantity,
        unitOfMeasurementSelected: customerReceptionMaterialItems.unitOfMeasurementSelected,
        materialCode: contractItems.materialCode,
        baseUnit: materials.unitOfMeasurement,
      })
      .from(customerReceptionMaterialItems)
      .innerJoin(contractItems, eq(customerReceptionMaterialItems.contractItemId, contractItems.id))
      .innerJoin(materials, eq(contractItems.materialCode, materials.code))
      .where(inArray(customerReceptionMaterialItems.contractItemId, contractItemIds));

    const conversionsByMaterial = await this.loadConversionsByMaterial(
      [...new Set(rows.map((row) => row.materialCode).filter((code): code is string => Boolean(code)))],
    );

    for (const row of rows) {
      if (!row.materialCode) continue;
      const factor = resolveConversionFactor(
        row.unitOfMeasurementSelected as MaterialUnit,
        row.baseUnit as MaterialUnit,
        conversionsByMaterial.get(row.materialCode) ?? [],
      );
      receivedBase.set(
        row.contractItemId,
        (receivedBase.get(row.contractItemId) ?? 0) + toBaseQuantity(Number(row.quantity), factor),
      );
    }

    return receivedBase;
  }

  private async getReturnedBaseByContractItemId(contractItemIds: string[], excludeReturnId: string | null) {
    const returnedBase = new Map<string, number>();
    if (contractItemIds.length === 0) return returnedBase;

    const conditions: SQL[] = [inArray(customerReceptionMaterialItems.contractItemId, contractItemIds)];
    if (excludeReturnId) {
      conditions.push(ne(customerReturnMaterialItems.customerReturnId, excludeReturnId));
    }

    const rows = await this.db
      .select({
        contractItemId: customerReceptionMaterialItems.contractItemId,
        quantity: customerReturnMaterialItems.quantity,
        unitOfMeasurementSelected: customerReturnMaterialItems.unitOfMeasurementSelected,
        materialCode: contractItems.materialCode,
        baseUnit: materials.unitOfMeasurement,
      })
      .from(customerReturnMaterialItems)
      .innerJoin(
        customerReceptionMaterialItems,
        eq(customerReturnMaterialItems.customerReceptionMaterialItemId, customerReceptionMaterialItems.id),
      )
      .innerJoin(contractItems, eq(customerReceptionMaterialItems.contractItemId, contractItems.id))
      .innerJoin(materials, eq(contractItems.materialCode, materials.code))
      .where(and(...conditions));

    const conversionsByMaterial = await this.loadConversionsByMaterial(
      [...new Set(rows.map((row) => row.materialCode).filter((code): code is string => Boolean(code)))],
    );

    for (const row of rows) {
      if (!row.materialCode) continue;
      const factor = resolveConversionFactor(
        row.unitOfMeasurementSelected as MaterialUnit,
        row.baseUnit as MaterialUnit,
        conversionsByMaterial.get(row.materialCode) ?? [],
      );
      returnedBase.set(
        row.contractItemId,
        (returnedBase.get(row.contractItemId) ?? 0) + toBaseQuantity(Number(row.quantity), factor),
      );
    }

    return returnedBase;
  }

  private async loadConversionsByMaterial(materialCodes: string[]) {
    const conversionsByMaterial = new Map<string, UnitConversion[]>();
    if (materialCodes.length === 0) return conversionsByMaterial;

    const conversionRows = await this.db.query.materialUnitConversions.findMany({
      where: inArray(materialUnitConversions.materialCode, materialCodes),
      columns: { materialCode: true, unit: true, conversionFactorToBase: true },
    });

    for (const row of conversionRows) {
      const list = conversionsByMaterial.get(row.materialCode) ?? [];
      list.push({
        unit: row.unit as MaterialUnit,
        conversionFactorToBase: Number(row.conversionFactorToBase),
      });
      conversionsByMaterial.set(row.materialCode, list);
    }

    return conversionsByMaterial;
  }

  private async replaceProductItems(
    tx: Tx,
    returnId: string,
    existing: { id: string; customerReceptionItemId: string; notes: string | null }[],
    next: { customerReceptionItemId: string; notes: string | null }[],
  ) {
    const existingByReceptionItemId = new Map(existing.map((row) => [row.customerReceptionItemId, row]));
    const nextByReceptionItemId = new Map(next.map((row) => [row.customerReceptionItemId, row]));

    const toDelete = existing
      .filter((row) => !nextByReceptionItemId.has(row.customerReceptionItemId))
      .map((row) => row.id);
    if (toDelete.length > 0) {
      await tx.delete(customerReturnItems).where(inArray(customerReturnItems.id, toDelete));
    }

    const toInsert = next.filter((row) => !existingByReceptionItemId.has(row.customerReceptionItemId));
    if (toInsert.length > 0) {
      await tx.insert(customerReturnItems).values(
        toInsert.map((row) => ({
          customerReturnId: returnId,
          customerReceptionItemId: row.customerReceptionItemId,
          notes: row.notes,
        })),
      );
    }

    for (const row of next) {
      const current = existingByReceptionItemId.get(row.customerReceptionItemId);
      if (!current) continue;
      if ((current.notes ?? null) === (row.notes ?? null)) continue;
      await tx.update(customerReturnItems).set({ notes: row.notes }).where(eq(customerReturnItems.id, current.id));
    }
  }

  private async replaceMaterialItems(
    tx: Tx,
    returnId: string,
    existing: {
      id: string;
      customerReceptionMaterialItemId: string;
      quantity: string | number;
      unitOfMeasurementSelected: MaterialUnit | string;
      notes: string | null;
    }[],
    next: {
      customerReceptionMaterialItemId: string;
      quantity: number;
      unitOfMeasurementSelected: MaterialUnit;
      notes: string | null;
    }[],
  ) {
    const existingByLineId = new Map(existing.map((row) => [row.customerReceptionMaterialItemId, row]));
    const nextByLineId = new Map(next.map((row) => [row.customerReceptionMaterialItemId, row]));

    const toDelete = existing
      .filter((row) => !nextByLineId.has(row.customerReceptionMaterialItemId))
      .map((row) => row.id);
    if (toDelete.length > 0) {
      await tx.delete(customerReturnMaterialItems).where(inArray(customerReturnMaterialItems.id, toDelete));
    }

    const toInsert = next.filter((row) => !existingByLineId.has(row.customerReceptionMaterialItemId));
    if (toInsert.length > 0) {
      await tx.insert(customerReturnMaterialItems).values(
        toInsert.map((row) => ({
          customerReturnId: returnId,
          customerReceptionMaterialItemId: row.customerReceptionMaterialItemId,
          quantity: row.quantity,
          unitOfMeasurementSelected: row.unitOfMeasurementSelected,
          notes: row.notes,
        })),
      );
    }

    for (const row of next) {
      const current = existingByLineId.get(row.customerReceptionMaterialItemId);
      if (!current) continue;
      const sameQuantity = Math.abs(Number(current.quantity) - row.quantity) <= QTY_EPSILON;
      const sameUnit = current.unitOfMeasurementSelected === row.unitOfMeasurementSelected;
      const sameNotes = (current.notes ?? null) === (row.notes ?? null);
      if (sameQuantity && sameUnit && sameNotes) continue;

      await tx
        .update(customerReturnMaterialItems)
        .set({
          quantity: row.quantity,
          unitOfMeasurementSelected: row.unitOfMeasurementSelected,
          notes: row.notes,
        })
        .where(eq(customerReturnMaterialItems.id, current.id));
    }
  }

  private async lockUnits(tx: Tx, unitIds: string[]) {
    const uniqueIds = [...new Set(unitIds)];
    if (uniqueIds.length === 0) return;
    await tx.select({ id: productUnits.id }).from(productUnits).where(inArray(productUnits.id, uniqueIds)).for('update');
  }

  private async productUnitIdsForReceptionItems(receptionItemIds: string[]) {
    if (receptionItemIds.length === 0) return [];
    const rows = await this.db
      .select({ productUnitId: customerReceptionItems.productUnitId })
      .from(customerReceptionItems)
      .where(inArray(customerReceptionItems.id, receptionItemIds));
    return rows.map((row) => row.productUnitId);
  }

  private async clearUnitCaches(tx: Tx, unitIds: string[]) {
    const uniqueIds = [...new Set(unitIds)];
    if (uniqueIds.length === 0) return;
    await tx
      .update(productUnits)
      .set({ customerReceivedAt: null, deliveredAt: null, installedAt: null })
      .where(and(inArray(productUnits.id, uniqueIds), isNull(productUnits.cancelledAt)));
  }

  private async restoreUnitCaches(tx: Tx, receptionItemIds: string[]) {
    if (receptionItemIds.length === 0) return;

    const rows = await tx
      .select({
        productUnitId: customerReceptionItems.productUnitId,
        receivedAt: customerReceptions.receivedAt,
        cancelledAt: productUnits.cancelledAt,
      })
      .from(customerReceptionItems)
      .innerJoin(customerReceptions, eq(customerReceptionItems.customerReceptionId, customerReceptions.id))
      .innerJoin(productUnits, eq(customerReceptionItems.productUnitId, productUnits.id))
      .where(inArray(customerReceptionItems.id, receptionItemIds));

    for (const row of rows) {
      if (row.cancelledAt) continue;

      const [delivery] = await tx
        .select({ completedAt: deliveries.completedAt })
        .from(deliveryItems)
        .innerJoin(deliveries, eq(deliveryItems.deliveryId, deliveries.id))
        .where(
          and(
            eq(deliveryItems.productUnitId, row.productUnitId),
            isNotNull(deliveries.completedAt),
            isNull(deliveries.cancelledAt),
          ),
        )
        .orderBy(desc(deliveries.completedAt))
        .limit(1);

      const [installation] = await tx
        .select({ completedAt: installations.completedAt })
        .from(installationItems)
        .innerJoin(installations, eq(installationItems.installationId, installations.id))
        .where(
          and(
            eq(installationItems.productUnitId, row.productUnitId),
            isNotNull(installations.completedAt),
            isNull(installations.cancelledAt),
          ),
        )
        .orderBy(desc(installations.completedAt))
        .limit(1);

      await tx
        .update(productUnits)
        .set({
          customerReceivedAt: row.receivedAt,
          deliveredAt: delivery?.completedAt ?? null,
          installedAt: installation?.completedAt ?? null,
        })
        .where(eq(productUnits.id, row.productUnitId));
    }
  }

  private async reopenCompletedContract(tx: Tx, contractId: string) {
    await tx
      .update(contracts)
      .set({ completedAt: null })
      .where(and(eq(contracts.id, contractId), isNotNull(contracts.completedAt), isNull(contracts.cancelledAt)));
  }
}
