import {
  and,
  eq,
  ilike,
  inArray,
  isNull,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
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
import { CreateCustomerReceptionDto } from './dto/create-customer-reception.dto';
import { CreateCustomerReceptionMaterialItemDto } from './dto/create-customer-reception-material-item.dto';
import { CreateCustomerReceptionProductItemDto } from './dto/create-customer-reception-product-item.dto';
import { UpdateCustomerReceptionDto } from './dto/update-customer-reception.dto';

const USER_COLUMNS = { id: true, name: true } as const;
const CUSTOMER_COLUMNS = { id: true, code: true, name: true } as const;
const CODE_COLUMNS = { id: true, code: true } as const;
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
export class CustomerReceptionsService {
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
      const searchParts: SQL[] = [
        ilike(customerReceptions.code, `%${trimmed}%`),
        ilike(customerReceptions.notes, `%${trimmed}%`),
      ];
      searchParts.push(ilike(customerReceptions.legacyNumber, `%${trimmed}%`));
      additionalConditions.push(or(...searchParts)!);
    }

    const result = await this.queryBuilderService.execute(customerReceptions, filterParams, {
      filtering: true,
      fieldLimiting: true,
      sorting: true,
      pagination: true,
      additionalConditions,
      joinFilters: {
        customerId: {
          localColumn: customerReceptions.contractId,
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
        delivery: { columns: CODE_COLUMNS },
        installation: { columns: CODE_COLUMNS },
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
              `Contract on customer reception ${String(row.code ?? row.id)} is missing.`,
              `مراجعة العقد في سند الاستلام ${String(row.code ?? row.id)} غير موجودة.`,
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

  public async getNextLegacyNumber() {
    // legacy_number is text: take the numeric max over digit-only values (max on text would sort '9' above '10')
    const [row] = await this.db
      .select({ maxLegacyNumber: sql<string | null>`max(${customerReceptions.legacyNumber}::bigint)` })
      .from(customerReceptions)
      .where(sql`${customerReceptions.legacyNumber} ~ '^[0-9]{1,15}$'`);

    const maxLegacyNumber = row?.maxLegacyNumber;
    return { nextLegacyNumber: maxLegacyNumber == null ? 1 : Number(maxLegacyNumber) + 1 };
  }

  public async get(id: string) {
    const reception = await this.db.query.customerReceptions.findFirst({
      where: eq(customerReceptions.id, id),
      with: {
        contract: {
          columns: CONTRACT_COLUMNS,
          with: {
            customer: { columns: CUSTOMER_COLUMNS },
          },
        },
        delivery: { columns: CODE_COLUMNS },
        installation: { columns: CODE_COLUMNS },
        createdBy: { columns: USER_COLUMNS },
        items: {
          columns: { id: true, notes: true, productUnitId: true },
        },
        materialItems: {
          columns: {
            id: true,
            quantity: true,
            unitOfMeasurementSelected: true,
            notes: true,
            contractItemId: true,
          },
        },
      },
    });

    if (!reception) {
      throw new NotFoundException(
        translate(`Customer reception with ID ${id} does not exist.`, `لا يوجد استلام عميل بالمعرف ${id}.`),
      );
    }

    const productUnitIds = reception.items.map((item) => item.productUnitId);
    const productUnitById = new Map<
      string,
      {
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

    if (productUnitIds.length > 0) {
      const unitRows = await this.db
        .select({
          productUnitId: productUnits.id,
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
        .from(productUnits)
        .innerJoin(contractItems, eq(productUnits.contractItemId, contractItems.id))
        .innerJoin(products, eq(contractItems.productCode, products.code))
        .innerJoin(productDimensions, eq(contractItems.productDimensionId, productDimensions.id))
        .where(inArray(productUnits.id, productUnitIds));

      for (const row of unitRows) {
        productUnitById.set(row.productUnitId, {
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

    const receptionItemIds = reception.items.map((item) => item.id);
    const returnedReceptionItemIds = new Set<string>();
    if (receptionItemIds.length > 0) {
      const returnedRows = await this.db
        .select({ customerReceptionItemId: customerReturnItems.customerReceptionItemId })
        .from(customerReturnItems)
        .where(inArray(customerReturnItems.customerReceptionItemId, receptionItemIds));
      for (const row of returnedRows) returnedReceptionItemIds.add(row.customerReceptionItemId);
    }

    const receptionMaterialItemIds = reception.materialItems.map((item) => item.id);
    const returnedBaseByReceptionMaterialItemId = new Map<string, number>();
    const conversionsByMaterial = new Map<string, UnitConversion[]>();
    if (receptionMaterialItemIds.length > 0) {
      const returnedMaterialRows = await this.db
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
        .where(inArray(customerReturnMaterialItems.customerReceptionMaterialItemId, receptionMaterialItemIds));

      const materialCodes = [
        ...new Set(returnedMaterialRows.map((row) => row.materialCode).filter((code): code is string => Boolean(code))),
      ];
      if (materialCodes.length > 0) {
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
      }

      for (const row of returnedMaterialRows) {
        if (!row.materialCode) continue;
        const factor = resolveConversionFactor(
          row.unitOfMeasurementSelected as MaterialUnit,
          row.baseUnit as MaterialUnit,
          conversionsByMaterial.get(row.materialCode) ?? [],
        );
        returnedBaseByReceptionMaterialItemId.set(
          row.customerReceptionMaterialItemId,
          (returnedBaseByReceptionMaterialItemId.get(row.customerReceptionMaterialItemId) ?? 0) +
            toBaseQuantity(Number(row.quantity), factor),
        );
      }
    }

    const contractItemIds = reception.materialItems.map((item) => item.contractItemId);
    const materialLineByContractItemId = new Map<
      string,
      {
        title: string | null;
        material: {
          code: string;
          title: string;
          unitOfMeasurement: string;
          materialType: string;
        };
      }
    >();

    if (contractItemIds.length > 0) {
      const materialRows = await this.db
        .select({
          contractItemId: contractItems.id,
          title: contractItems.title,
          materialCode: materials.code,
          materialTitle: materials.title,
          unitOfMeasurement: materials.unitOfMeasurement,
          materialType: materials.materialType,
        })
        .from(contractItems)
        .innerJoin(materials, eq(contractItems.materialCode, materials.code))
        .where(inArray(contractItems.id, contractItemIds));

      for (const row of materialRows) {
        materialLineByContractItemId.set(row.contractItemId, {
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
      id: reception.id,
      code: reception.code,
      contractId: reception.contractId,
      deliveryId: reception.deliveryId,
      installationId: reception.installationId,
      receivedAt: reception.receivedAt,
      legacyNumber: reception.legacyNumber,
      notes: reception.notes,
      createdAt: reception.createdAt,
      createdBy: reception.createdBy,
      contract: {
        id: reception.contract.id,
        code: reception.contract.code,
        legacyNumber: reception.contract.legacyNumber,
      },
      customer: reception.contract.customer,
      delivery: reception.delivery,
      installation: reception.installation,
      items: reception.items.map((item) => {
        const unit = productUnitById.get(item.productUnitId);
        if (!unit) {
          throw new NotFoundException(
            translate(
              `Product unit ${item.productUnitId} on reception ${reception.code} is missing.`,
              `وحدة المنتج ${item.productUnitId} في الاستلام ${reception.code} غير موجودة.`,
            ),
          );
        }

        return {
          id: item.id,
          notes: item.notes,
          productUnitId: item.productUnitId,
          contractItemId: unit.contractItemId,
          title: unit.title,
          serialNumber: unit.serialNumber,
          supplierSerialNumber: unit.supplierSerialNumber,
          product: unit.product,
          productDimension: unit.productDimension,
          returned: returnedReceptionItemIds.has(item.id),
        };
      }),
      materialItems: reception.materialItems.map((item) => {
        const line = materialLineByContractItemId.get(item.contractItemId);
        if (!line) {
          throw new NotFoundException(
            translate(
              `Contract line ${item.contractItemId} on reception ${reception.code} is missing.`,
              `بند مراجعة العقد ${item.contractItemId} في الاستلام ${reception.code} غير موجود.`,
            ),
          );
        }

        const returnedBase = returnedBaseByReceptionMaterialItemId.get(item.id) ?? 0;
        const lineFactor = resolveConversionFactor(
          item.unitOfMeasurementSelected as MaterialUnit,
          line.material.unitOfMeasurement as MaterialUnit,
          conversionsByMaterial.get(line.material.code) ?? [],
        );
        return {
          id: item.id,
          quantity: toNumber(item.quantity),
          unitOfMeasurementSelected: item.unitOfMeasurementSelected,
          notes: item.notes,
          contractItemId: item.contractItemId,
          title: line.title,
          material: line.material,
          quantityReturned: lineFactor === 0 ? returnedBase : returnedBase / lineFactor,
        };
      }),
    };
  }

  public async create(createDto: CreateCustomerReceptionDto, user: User) {
    const items = createDto.items ?? [];
    const materialItems = createDto.materialItems ?? [];
    this.assertHasLines(items, materialItems);
    this.assertNoDuplicateProductUnits(items.map((item) => item.productUnitId));
    this.assertNoDuplicateMaterialLines(materialItems.map((item) => item.contractItemId));
    await this.assertLegacyNumberAvailable(createDto.legacyNumber);

    const contract = await this.loadWritableContract(createDto.contractId);
    const prepared = await this.prepareLines({
      contractId: contract.id,
      items,
      materialItems,
      excludeReceptionId: null,
    });

    const receivedAt = new Date(createDto.receivedAt);

    const receptionId = await this.db.transaction(async (tx) => {
      const [reception] = await tx
        .insert(customerReceptions)
        .values({
          code: sql`DEFAULT`,
          contractId: contract.id,
          legacyNumber: createDto.legacyNumber,
          receivedAt,
          notes: createDto.notes ?? null,
          createdBy: user.id,
        })
        .returning();

      if (prepared.productItems.length > 0) {
        await tx.insert(customerReceptionItems).values(
          prepared.productItems.map((item) => ({
            customerReceptionId: reception.id,
            productUnitId: item.productUnitId,
            notes: item.notes,
          })),
        );
      }

      if (prepared.materialItems.length > 0) {
        await tx.insert(customerReceptionMaterialItems).values(
          prepared.materialItems.map((item) => ({
            customerReceptionId: reception.id,
            contractItemId: item.contractItemId,
            quantity: item.quantity,
            unitOfMeasurementSelected: item.unitOfMeasurementSelected,
            notes: item.notes,
          })),
        );
      }

      await this.syncCustomerReceivedAt(
        tx,
        prepared.productItems.map((item) => item.productUnitId),
        [],
        receivedAt,
      );

      return reception.id;
    });

    return this.get(receptionId);
  }

  public async update(id: string, updateDto: UpdateCustomerReceptionDto) {
    const items = updateDto.items ?? [];
    const materialItems = updateDto.materialItems ?? [];
    this.assertHasLines(items, materialItems);
    this.assertNoDuplicateProductUnits(items.map((item) => item.productUnitId));
    this.assertNoDuplicateMaterialLines(materialItems.map((item) => item.contractItemId));

    const existing = await this.db.query.customerReceptions.findFirst({
      where: eq(customerReceptions.id, id),
      columns: { id: true, contractId: true, receivedAt: true, notes: true },
      with: {
        items: { columns: { id: true, productUnitId: true, notes: true } },
        materialItems: {
          columns: {
            id: true,
            contractItemId: true,
            quantity: true,
            unitOfMeasurementSelected: true,
            notes: true,
          },
        },
      },
    });

    if (!existing) {
      throw new NotFoundException(
        translate(`Customer reception with ID ${id} does not exist.`, `لا يوجد استلام عميل بالمعرف ${id}.`),
      );
    }

    await this.loadWritableContract(existing.contractId);
    const prepared = await this.prepareLines({
      contractId: existing.contractId,
      items,
      materialItems,
      excludeReceptionId: existing.id,
    });

    const receivedAt = new Date(updateDto.receivedAt);
    const nextProductUnitIds = new Set(prepared.productItems.map((item) => item.productUnitId));
    const removedProductUnitIds = existing.items
      .map((item) => item.productUnitId)
      .filter((unitId) => !nextProductUnitIds.has(unitId));

    await this.assertReceptionUpdateKeepsReturns(existing.id, existing.items, existing.materialItems, prepared);

    await this.db.transaction(async (tx) => {
      await tx
        .update(customerReceptions)
        .set({
          receivedAt,
          notes: updateDto.notes ?? null,
        })
        .where(eq(customerReceptions.id, existing.id));

      await this.replaceProductItems(tx, existing.id, existing.items, prepared.productItems);
      await this.replaceMaterialItems(tx, existing.id, existing.materialItems, prepared.materialItems);
      await this.syncCustomerReceivedAt(tx, [...nextProductUnitIds], removedProductUnitIds, receivedAt);
    });

    return this.get(existing.id);
  }

  private assertHasLines(
    items: CreateCustomerReceptionProductItemDto[],
    materialItems: CreateCustomerReceptionMaterialItemDto[],
  ) {
    if (items.length === 0 && materialItems.length === 0) {
      throw new BadRequestException(
        translate(
          'A reception voucher must include at least one product unit or material quantity.',
          'يجب أن يتضمن سند الاستلام وحدة منتج واحدة كمية مادة واحدة على الأقل.',
        ),
      );
    }
  }

  private assertNoDuplicateProductUnits(productUnitIds: string[]) {
    if (new Set(productUnitIds).size !== productUnitIds.length) {
      throw new BadRequestException(
        translate('Duplicate product units are not allowed.', 'لا يُسمح بتكرار وحدات المنتج.'),
      );
    }
  }

  private assertNoDuplicateMaterialLines(contractItemIds: string[]) {
    if (new Set(contractItemIds).size !== contractItemIds.length) {
      throw new BadRequestException(
        translate(
          'Duplicate material contract lines are not allowed on the same reception.',
          'لا يُسمح بتكرار بنود المواد على نفس سند الاستلام.',
        ),
      );
    }
  }

  private async assertLegacyNumberAvailable(legacyNumber: string, excludeReceptionId: string | null = null) {
    const conditions: SQL[] = [eq(customerReceptions.legacyNumber, legacyNumber)];
    if (excludeReceptionId) {
      conditions.push(ne(customerReceptions.id, excludeReceptionId));
    }

    const clash = await this.db.query.customerReceptions.findFirst({
      where: and(...conditions),
      columns: { id: true },
    });

    if (clash) {
      throw new ConflictException(
        translate(
          `Reception paper number ${legacyNumber} is already used.`,
          `رقم سند الاستلام الورقي ${legacyNumber} مستخدم بالفعل.`,
        ),
      );
    }
  }

  private async loadWritableContract(contractId: string) {
    const contract = await this.db.query.contracts.findFirst({
      where: eq(contracts.id, contractId),
      columns: { id: true, cancelledAt: true },
    });

    if (!contract) {
      throw new NotFoundException(
        translate(`Contract review with ID ${contractId} does not exist.`, `لا توجد مراجعة عقد بالمعرف ${contractId}.`),
      );
    }

    if (contract.cancelledAt) {
      throw new BadRequestException(
        translate(
          'Cannot create or update a reception for a cancelled contract review.',
          'لا يمكن إنشاء أو تحديث سند استلام لمراجعة عقد ملغاة.',
        ),
      );
    }

    return contract;
  }

  private async prepareLines(args: {
    contractId: string;
    items: CreateCustomerReceptionProductItemDto[];
    materialItems: CreateCustomerReceptionMaterialItemDto[];
    excludeReceptionId: string | null;
  }) {
    const productItems = await this.prepareProductItems(
      args.contractId,
      args.items,
      args.excludeReceptionId,
    );
    const materialItems = await this.prepareMaterialItems(
      args.contractId,
      args.materialItems,
      args.excludeReceptionId,
    );

    return { productItems, materialItems };
  }

  private async prepareProductItems(
    contractId: string,
    items: CreateCustomerReceptionProductItemDto[],
    excludeReceptionId: string | null,
  ) {
    if (items.length === 0) return [];

    const productUnitIds = items.map((item) => item.productUnitId);
    const unitRows = await this.db
      .select({
        productUnitId: productUnits.id,
        contractId: contracts.id,
        cancelledAt: productUnits.cancelledAt,
        itemCancelledAt: contractItems.cancelledAt,
      })
      .from(productUnits)
      .innerJoin(contractItems, eq(productUnits.contractItemId, contractItems.id))
      .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
      .where(inArray(productUnits.id, productUnitIds));

    const unitById = new Map(unitRows.map((row) => [row.productUnitId, row]));

    for (const item of items) {
      const unit = unitById.get(item.productUnitId);
      if (!unit) {
        throw new NotFoundException(
          translate(
            `Product unit ${item.productUnitId} does not exist.`,
            `وحدة المنتج ${item.productUnitId} غير موجودة.`,
          ),
        );
      }
      if (unit.contractId !== contractId) {
        throw new BadRequestException(
          translate(
            `Product unit ${item.productUnitId} does not belong to the selected contract review.`,
            `وحدة المنتج ${item.productUnitId} لا تنتمي إلى مراجعة العقد المحددة.`,
          ),
        );
      }
      if (unit.cancelledAt || unit.itemCancelledAt) {
        throw new BadRequestException(
          translate(
            `Product unit ${item.productUnitId} is cancelled.`,
            `وحدة المنتج ${item.productUnitId} ملغاة.`,
          ),
        );
      }
    }

    const occupiedConditions: SQL[] = [
      inArray(customerReceptionItems.productUnitId, productUnitIds),
      isNull(customerReturnItems.id),
    ];
    if (excludeReceptionId) {
      occupiedConditions.push(ne(customerReceptionItems.customerReceptionId, excludeReceptionId));
    }

    const occupied = await this.db
      .select({ productUnitId: customerReceptionItems.productUnitId })
      .from(customerReceptionItems)
      .leftJoin(customerReturnItems, eq(customerReturnItems.customerReceptionItemId, customerReceptionItems.id))
      .where(and(...occupiedConditions));

    if (occupied.length > 0) {
      throw new ConflictException(
        translate(
          `Product unit(s) already on another reception: ${occupied.map((row) => row.productUnitId).join(', ')}.`,
          `وحدة/وحدات المنتج موجودة بالفعل في سند استلام آخر: ${occupied.map((row) => row.productUnitId).join(', ')}.`,
        ),
      );
    }

    return items.map((item) => ({
      productUnitId: item.productUnitId,
      notes: item.notes ?? null,
    }));
  }

  private async prepareMaterialItems(
    contractId: string,
    items: CreateCustomerReceptionMaterialItemDto[],
    excludeReceptionId: string | null,
  ) {
    if (items.length === 0) return [];

    const contractItemIds = items.map((item) => item.contractItemId);
    const lineRows = await this.db.query.contractItems.findMany({
      where: inArray(contractItems.id, contractItemIds),
      columns: {
        id: true,
        contractId: true,
        itemType: true,
        quantity: true,
        unitOfMeasurementSelected: true,
        cancelledAt: true,
        materialCode: true,
      },
      with: {
        material: {
          columns: { code: true, unitOfMeasurement: true },
          with: {
            unitConversions: { columns: { unit: true, conversionFactorToBase: true } },
          },
        },
      },
    });

    const lineById = new Map(lineRows.map((row) => [row.id, row]));

    for (const item of items) {
      const line = lineById.get(item.contractItemId);
      if (!line) {
        throw new NotFoundException(
          translate(
            `Contract line ${item.contractItemId} does not exist.`,
            `بند مراجعة العقد ${item.contractItemId} غير موجود.`,
          ),
        );
      }
      if (line.contractId !== contractId) {
        throw new BadRequestException(
          translate(
            `Contract line ${item.contractItemId} does not belong to the selected contract review.`,
            `بند مراجعة العقد ${item.contractItemId} لا ينتمي إلى مراجعة العقد المحددة.`,
          ),
        );
      }
      if (line.itemType !== LINE_ITEM_TYPES.MATERIAL || !line.materialCode || !line.material) {
        throw new BadRequestException(
          translate(
            `Contract line ${item.contractItemId} is not a material line.`,
            `بند مراجعة العقد ${item.contractItemId} ليس بند مادة.`,
          ),
        );
      }
      if (line.cancelledAt) {
        throw new BadRequestException(
          translate(
            `Contract line ${item.contractItemId} is cancelled.`,
            `بند مراجعة العقد ${item.contractItemId} ملغى.`,
          ),
        );
      }
      if (!line.unitOfMeasurementSelected) {
        throw new BadRequestException(
          translate(
            `Contract line ${item.contractItemId} is missing a unit of measurement.`,
            `بند مراجعة العقد ${item.contractItemId} بلا وحدة قياس.`,
          ),
        );
      }
    }

    await this.materialUnitValidationService.assertValidSelectedUnits(
      items.map((item) => {
        const line = lineById.get(item.contractItemId)!;
        return {
          materialCode: line.materialCode!,
          unitOfMeasurementSelected: item.unitOfMeasurementSelected,
        };
      }),
    );

    const previouslyReceivedBase = await this.getPreviouslyNetReceivedBaseByContractItemId(
      contractItemIds,
      excludeReceptionId,
    );

    for (const item of items) {
      const line = lineById.get(item.contractItemId)!;
      const conversions: UnitConversion[] = (line.material!.unitConversions ?? []).map((conversion) => ({
        unit: conversion.unit as MaterialUnit,
        conversionFactorToBase: Number(conversion.conversionFactorToBase),
      }));
      const baseUnit = line.material!.unitOfMeasurement as MaterialUnit;
      const lineUnit = line.unitOfMeasurementSelected as MaterialUnit;
      const orderedBase = toBaseQuantity(
        Number(line.quantity),
        resolveConversionFactor(lineUnit, baseUnit, conversions),
      );
      const previousBase = previouslyReceivedBase.get(item.contractItemId) ?? 0;
      const incomingBase = toBaseQuantity(
        Number(item.quantity),
        resolveConversionFactor(item.unitOfMeasurementSelected, baseUnit, conversions),
      );

      if (previousBase + incomingBase > orderedBase + QTY_EPSILON) {
        throw new BadRequestException(
          translate(
            `Received quantity for contract line ${item.contractItemId} exceeds the remaining contract quantity.`,
            `الكمية المستلمة لبند مراجعة العقد ${item.contractItemId} تتجاوز الكمية المتبقية في العقد.`,
          ),
        );
      }
    }

    return items.map((item) => ({
      contractItemId: item.contractItemId,
      quantity: Number(item.quantity),
      unitOfMeasurementSelected: item.unitOfMeasurementSelected,
      notes: item.notes ?? null,
    }));
  }

  private async getPreviouslyNetReceivedBaseByContractItemId(
    contractItemIds: string[],
    excludeReceptionId: string | null,
  ) {
    const receivedBase = new Map<string, number>();
    if (contractItemIds.length === 0) return receivedBase;

    const conditions: SQL[] = [inArray(customerReceptionMaterialItems.contractItemId, contractItemIds)];
    if (excludeReceptionId) {
      conditions.push(ne(customerReceptionMaterialItems.customerReceptionId, excludeReceptionId));
    }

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
      .where(and(...conditions));

    const returnedRows = await this.db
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
      .where(inArray(customerReceptionMaterialItems.contractItemId, contractItemIds));

    const materialCodes = [
      ...new Set(
        [...rows, ...returnedRows].map((row) => row.materialCode).filter((code): code is string => Boolean(code)),
      ),
    ];
    const conversionsByMaterial = new Map<string, UnitConversion[]>();

    if (materialCodes.length > 0) {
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
    }

    for (const row of rows) {
      if (!row.materialCode) continue;
      const conversions = conversionsByMaterial.get(row.materialCode) ?? [];
      const factor = resolveConversionFactor(
        row.unitOfMeasurementSelected as MaterialUnit,
        row.baseUnit as MaterialUnit,
        conversions,
      );
      receivedBase.set(
        row.contractItemId,
        (receivedBase.get(row.contractItemId) ?? 0) + toBaseQuantity(Number(row.quantity), factor),
      );
    }

    for (const row of returnedRows) {
      if (!row.materialCode) continue;
      const conversions = conversionsByMaterial.get(row.materialCode) ?? [];
      const factor = resolveConversionFactor(
        row.unitOfMeasurementSelected as MaterialUnit,
        row.baseUnit as MaterialUnit,
        conversions,
      );
      receivedBase.set(
        row.contractItemId,
        (receivedBase.get(row.contractItemId) ?? 0) - toBaseQuantity(Number(row.quantity), factor),
      );
    }

    return receivedBase;
  }

  private async assertReceptionUpdateKeepsReturns(
    receptionId: string,
    existingItems: { id: string; productUnitId: string }[],
    existingMaterialItems: {
      id: string;
      contractItemId: string;
      quantity: string | number;
      unitOfMeasurementSelected: MaterialUnit | string;
    }[],
    prepared: {
      productItems: { productUnitId: string }[];
      materialItems: { contractItemId: string; quantity: number; unitOfMeasurementSelected: MaterialUnit }[];
    },
  ) {
    const nextUnitIds = new Set(prepared.productItems.map((item) => item.productUnitId));
    const removedItemIds = existingItems.filter((item) => !nextUnitIds.has(item.productUnitId)).map((item) => item.id);
    if (removedItemIds.length > 0) {
      const returned = await this.db
        .select({ id: customerReturnItems.customerReceptionItemId })
        .from(customerReturnItems)
        .where(inArray(customerReturnItems.customerReceptionItemId, removedItemIds));
      if (returned.length > 0) {
        throw new ConflictException(
          translate(
            'Cannot remove a product unit that has already been returned from this reception.',
            'لا يمكن حذف وحدة منتج تم إرجاعها من سند الاستلام هذا.',
          ),
        );
      }
    }

    const nextMaterialByLineId = new Map(prepared.materialItems.map((item) => [item.contractItemId, item]));
    const receptionMaterialIds = existingMaterialItems.map((item) => item.id);
    if (receptionMaterialIds.length === 0) return;

    const returnedRows = await this.db
      .select({
        receptionMaterialItemId: customerReturnMaterialItems.customerReceptionMaterialItemId,
        quantity: customerReturnMaterialItems.quantity,
        unitOfMeasurementSelected: customerReturnMaterialItems.unitOfMeasurementSelected,
        contractItemId: customerReceptionMaterialItems.contractItemId,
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
      .where(inArray(customerReturnMaterialItems.customerReceptionMaterialItemId, receptionMaterialIds));

    if (returnedRows.length === 0) return;

    const materialCodes = [...new Set(returnedRows.map((row) => row.materialCode).filter(Boolean))] as string[];
    const conversionsByMaterial = new Map<string, UnitConversion[]>();
    if (materialCodes.length > 0) {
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
    }

    const returnedBaseByReceptionItemId = new Map<string, number>();
    for (const row of returnedRows) {
      if (!row.materialCode) continue;
      const factor = resolveConversionFactor(
        row.unitOfMeasurementSelected as MaterialUnit,
        row.baseUnit as MaterialUnit,
        conversionsByMaterial.get(row.materialCode) ?? [],
      );
      returnedBaseByReceptionItemId.set(
        row.receptionMaterialItemId,
        (returnedBaseByReceptionItemId.get(row.receptionMaterialItemId) ?? 0) +
          toBaseQuantity(Number(row.quantity), factor),
      );
    }

    for (const existing of existingMaterialItems) {
      const returnedBase = returnedBaseByReceptionItemId.get(existing.id) ?? 0;
      if (returnedBase <= QTY_EPSILON) continue;
      const next = nextMaterialByLineId.get(existing.contractItemId);
      if (!next) {
        throw new ConflictException(
          translate(
            `Cannot remove material line ${existing.contractItemId} because quantity from this reception has been returned.`,
            `لا يمكن حذف بند المادة ${existing.contractItemId} لأن كمية من سند الاستلام هذا قد أُرجعت.`,
          ),
        );
      }
      const materialCode = returnedRows.find((row) => row.receptionMaterialItemId === existing.id)?.materialCode;
      const baseUnit = returnedRows.find((row) => row.receptionMaterialItemId === existing.id)?.baseUnit;
      if (!materialCode || !baseUnit) continue;
      const nextBase = toBaseQuantity(
        next.quantity,
        resolveConversionFactor(
          next.unitOfMeasurementSelected,
          baseUnit as MaterialUnit,
          conversionsByMaterial.get(materialCode) ?? [],
        ),
      );
      if (nextBase + QTY_EPSILON < returnedBase) {
        throw new ConflictException(
          translate(
            `Cannot reduce material line ${existing.contractItemId} below the quantity already returned from this reception.`,
            `لا يمكن تقليل بند المادة ${existing.contractItemId} إلى أقل من الكمية المرتجعة من سند الاستلام هذا.`,
          ),
        );
      }
    }

    void receptionId;
  }

  private async replaceProductItems(
    tx: Tx,
    receptionId: string,
    existing: { id: string; productUnitId: string; notes: string | null }[],
    next: { productUnitId: string; notes: string | null }[],
  ) {
    const existingByUnitId = new Map(existing.map((row) => [row.productUnitId, row]));
    const nextByUnitId = new Map(next.map((row) => [row.productUnitId, row]));

    const toDelete = existing.filter((row) => !nextByUnitId.has(row.productUnitId)).map((row) => row.id);
    if (toDelete.length > 0) {
      await tx.delete(customerReceptionItems).where(inArray(customerReceptionItems.id, toDelete));
    }

    const toInsert = next.filter((row) => !existingByUnitId.has(row.productUnitId));
    if (toInsert.length > 0) {
      await tx.insert(customerReceptionItems).values(
        toInsert.map((row) => ({
          customerReceptionId: receptionId,
          productUnitId: row.productUnitId,
          notes: row.notes,
        })),
      );
    }

    for (const row of next) {
      const current = existingByUnitId.get(row.productUnitId);
      if (!current) continue;
      if ((current.notes ?? null) === (row.notes ?? null)) continue;
      await tx
        .update(customerReceptionItems)
        .set({ notes: row.notes })
        .where(eq(customerReceptionItems.id, current.id));
    }
  }

  private async replaceMaterialItems(
    tx: Tx,
    receptionId: string,
    existing: {
      id: string;
      contractItemId: string;
      quantity: string | number;
      unitOfMeasurementSelected: MaterialUnit | string;
      notes: string | null;
    }[],
    next: {
      contractItemId: string;
      quantity: number;
      unitOfMeasurementSelected: MaterialUnit;
      notes: string | null;
    }[],
  ) {
    const existingByLineId = new Map(existing.map((row) => [row.contractItemId, row]));
    const nextByLineId = new Map(next.map((row) => [row.contractItemId, row]));

    const toDelete = existing.filter((row) => !nextByLineId.has(row.contractItemId)).map((row) => row.id);
    if (toDelete.length > 0) {
      await tx
        .delete(customerReceptionMaterialItems)
        .where(inArray(customerReceptionMaterialItems.id, toDelete));
    }

    const toInsert = next.filter((row) => !existingByLineId.has(row.contractItemId));
    if (toInsert.length > 0) {
      await tx.insert(customerReceptionMaterialItems).values(
        toInsert.map((row) => ({
          customerReceptionId: receptionId,
          contractItemId: row.contractItemId,
          quantity: row.quantity,
          unitOfMeasurementSelected: row.unitOfMeasurementSelected,
          notes: row.notes,
        })),
      );
    }

    for (const row of next) {
      const current = existingByLineId.get(row.contractItemId);
      if (!current) continue;
      const sameQuantity = Math.abs(Number(current.quantity) - row.quantity) <= QTY_EPSILON;
      const sameUnit = current.unitOfMeasurementSelected === row.unitOfMeasurementSelected;
      const sameNotes = (current.notes ?? null) === (row.notes ?? null);
      if (sameQuantity && sameUnit && sameNotes) continue;

      await tx
        .update(customerReceptionMaterialItems)
        .set({
          quantity: row.quantity,
          unitOfMeasurementSelected: row.unitOfMeasurementSelected,
          notes: row.notes,
        })
        .where(eq(customerReceptionMaterialItems.id, current.id));
    }
  }

  // Cache the reception date on units that still have this voucher as their open handover
  private async syncCustomerReceivedAt(tx: Tx, setUnitIds: string[], clearUnitIds: string[], receivedAt: Date) {
    if (setUnitIds.length > 0) {
      const openRows = await tx
        .select({ productUnitId: customerReceptionItems.productUnitId })
        .from(customerReceptionItems)
        .leftJoin(customerReturnItems, eq(customerReturnItems.customerReceptionItemId, customerReceptionItems.id))
        .where(and(inArray(customerReceptionItems.productUnitId, setUnitIds), isNull(customerReturnItems.id)));
      const openUnitIds = [...new Set(openRows.map((row) => row.productUnitId))];
      if (openUnitIds.length > 0) {
        await tx
          .update(productUnits)
          .set({ customerReceivedAt: receivedAt })
          .where(
            and(
              inArray(productUnits.id, openUnitIds),
              or(isNull(productUnits.customerReceivedAt), ne(productUnits.customerReceivedAt, receivedAt)),
            ),
          );
      }
    }

    if (clearUnitIds.length > 0) {
      await tx
        .update(productUnits)
        .set({ customerReceivedAt: null })
        .where(and(inArray(productUnits.id, clearUnitIds), isNull(productUnits.cancelledAt)));
    }
  }
}
