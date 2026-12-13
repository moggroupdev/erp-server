import { eq, inArray } from 'drizzle-orm';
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
  ) {}

  public async list(queryParams: QueryParams) {
    return this.queryBuilderService.execute(customerReceptions, queryParams, {
      filtering: true,
      searchableFields: ['code', 'notes'],
      fieldLimiting: true,
      sorting: true,
      pagination: true,
      withRelations: {
        customer: { columns: CUSTOMER_COLUMNS },
        delivery: { columns: CODE_COLUMNS },
        installation: { columns: CODE_COLUMNS },
        createdBy: { columns: USER_COLUMNS },
      },
    });
  }

  public async get(id: string) {
    const reception = await this.db.query.customerReceptions.findFirst({
      where: eq(customerReceptions.id, id),
      with: {
        customer: { columns: CUSTOMER_COLUMNS },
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
        serialNumber: string;
        supplierSerialNumber: string | null;
        contract: { id: string; code: string };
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
          serialNumber: productUnits.serialNumber,
          supplierSerialNumber: productUnits.supplierSerialNumber,
          contractId: contracts.id,
          contractCode: contracts.code,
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
        .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
        .innerJoin(products, eq(contractItems.productCode, products.code))
        .innerJoin(productDimensions, eq(contractItems.productDimensionId, productDimensions.id))
        .where(inArray(productUnits.id, productUnitIds));

      for (const row of unitRows) {
        productUnitById.set(row.productUnitId, {
          serialNumber: row.serialNumber,
          supplierSerialNumber: row.supplierSerialNumber,
          contract: { id: row.contractId, code: row.contractCode },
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
        contract: { id: string; code: string };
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
          contractId: contracts.id,
          contractCode: contracts.code,
          materialCode: materials.code,
          materialTitle: materials.title,
          unitOfMeasurement: materials.unitOfMeasurement,
          materialType: materials.materialType,
        })
        .from(contractItems)
        .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
        .innerJoin(materials, eq(contractItems.materialCode, materials.code))
        .where(inArray(contractItems.id, contractItemIds));

      for (const row of materialRows) {
        materialLineByContractItemId.set(row.contractItemId, {
          contract: { id: row.contractId, code: row.contractCode },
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
      customerId: reception.customerId,
      deliveryId: reception.deliveryId,
      installationId: reception.installationId,
      receivedAt: reception.receivedAt,
      notes: reception.notes,
      createdAt: reception.createdAt,
      createdBy: reception.createdBy,
      customer: reception.customer,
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
          serialNumber: unit.serialNumber,
          supplierSerialNumber: unit.supplierSerialNumber,
          contract: unit.contract,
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
          contract: line.contract,
          material: line.material,
        };
      }),
    };
  }
}
