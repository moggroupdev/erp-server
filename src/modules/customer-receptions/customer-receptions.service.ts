import { eq, ilike, inArray, or, type SQL } from 'drizzle-orm';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DRIZZLE, type DrizzleDB } from 'src/database/database.constants';
import {
  contractItems,
  contracts,
  customerReceptions,
  materials,
  productDimensions,
  products,
  productUnits,
} from 'src/database/schema';
import { translate } from 'src/utils/i18n/translate';
import { QueryBuilderService } from 'src/utils/services/query-builder.service';
import { type QueryParams } from 'src/utils/types';

const USER_COLUMNS = { id: true, name: true } as const;
const CUSTOMER_COLUMNS = { id: true, code: true, name: true } as const;
const CODE_COLUMNS = { id: true, code: true } as const;
const CONTRACT_COLUMNS = { id: true, code: true, legacyNumber: true } as const;

function toNumber(value: string | number): number {
  return Number(value);
}

function toNullableNumber(value: string | number | null): number | null {
  return value == null ? null : Number(value);
}

type ContractWithCustomer = {
  id: string;
  code: string;
  legacyNumber: string | null;
  customer: { id: string; code: string; name: string };
};

@Injectable()
export class CustomerReceptionsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly queryBuilderService: QueryBuilderService,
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
      if (/^\d+$/.test(trimmed)) {
        searchParts.push(eq(customerReceptions.legacyNumber, Number(trimmed)));
      }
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

        return {
          id: item.id,
          quantity: toNumber(item.quantity),
          unitOfMeasurementSelected: item.unitOfMeasurementSelected,
          notes: item.notes,
          contractItemId: item.contractItemId,
          title: line.title,
          material: line.material,
        };
      }),
    };
  }
}
