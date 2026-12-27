import { and, eq, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { DRIZZLE, type DrizzleDB } from 'src/database/database.constants';
import { contractItems, contracts, customers, productUnits } from 'src/database/schema';
import {
  PRODUCT_UNIT_STATE_VALUES,
  PRODUCT_UNIT_STATES,
  PRODUCT_WARRANTY_YEARS,
  WARRANTY_STATUS_VALUES,
  WARRANTY_STATUSES,
} from 'src/utils/constants';
import { translate } from 'src/utils/i18n/translate';
import { QueryBuilderService } from 'src/utils/services/query-builder.service';
import { type ProductUnitState, type QueryParams, type WarrantyStatus } from 'src/utils/types';

const USER_COLUMNS = { id: true, name: true } as const;
const CUSTOMER_COLUMNS = { id: true, code: true, name: true } as const;
const CONTRACT_COLUMNS = { id: true, code: true, legacyNumber: true } as const;

// Own columns exposed by the API. productionFinished/received/delivered/installed stay hidden until their modules exist.
const LIST_COLUMNS = {
  id: true,
  serialNumber: true,
  supplierSerialNumber: true,
  customerReceivedAt: true,
  warrantyStartedAt: true,
  cancelledAt: true,
  notes: true,
  createdAt: true,
} as const;

// Filter keys resolved here (not plain column filters).
const CUSTOM_FILTER_KEYS = ['state', 'warrantyStatus', 'received', 'productCode', 'customerId', 'contractId'] as const;

type DimensionRow = {
  id: string;
  length: string | number | null;
  depth: string | number | null;
  diameter: string | number | null;
  height: string | number;
};

type UnitRow = {
  id: string;
  serialNumber: string;
  supplierSerialNumber: string | null;
  customerReceivedAt: Date | null;
  warrantyStartedAt: Date | null;
  cancelledAt: Date | null;
  notes: string | null;
  createdAt: Date;
  createdBy?: { id: string; name: string } | null;
  contractItem: {
    id: string;
    title: string | null;
    notes?: string | null;
    quantity?: string | number;
    cancelledAt?: Date | null;
    cancellationReason?: string | null;
    previousVersionId?: string | null;
    nextVersions?: { id: string; cancelledAt: Date | null }[];
    product: { code: string; title: string } | null;
    productDimension: DimensionRow | null;
    contract: {
      id: string;
      code: string;
      legacyNumber: string | null;
      legacyWorkOrderNumber?: string | null;
      startedAt?: Date | null;
      completedAt?: Date | null;
      cancelledAt?: Date | null;
      deliveryTime?: Date | null;
      deliveryAddress?: { id: string; addressLine: string | null; cityId: string | null; countryId: string } | null;
      customer: { id: string; code: string; name: string; phone?: string | null };
    };
  };
  customerReceptionItems?: {
    notes: string | null;
    customerReception: { id: string; code: string; legacyNumber: string | null; receivedAt: Date };
    customerReturnItem?: { id: string } | null;
  }[];
};

function toNullableNumber(value: string | number | null | undefined): number | null {
  return value == null ? null : Number(value);
}

function firstValue(value: string | string[] | undefined): string | undefined {
  const single = Array.isArray(value) ? value[0] : value;
  const trimmed = single?.trim();
  return trimmed ? trimmed : undefined;
}

function resolveState(unit: { cancelledAt: Date | null; customerReceivedAt: Date | null }): ProductUnitState {
  if (unit.cancelledAt) return PRODUCT_UNIT_STATES.CANCELLED;
  if (unit.customerReceivedAt) return PRODUCT_UNIT_STATES.RECEIVED;
  return PRODUCT_UNIT_STATES.ACTIVE;
}

function resolveWarranty(startedAt: Date | null): { warrantyEndsAt: Date | null; warrantyStatus: WarrantyStatus } {
  if (!startedAt) return { warrantyEndsAt: null, warrantyStatus: WARRANTY_STATUSES.NOT_STARTED };
  const endsAt = new Date(startedAt);
  endsAt.setFullYear(endsAt.getFullYear() + PRODUCT_WARRANTY_YEARS);
  return {
    warrantyEndsAt: endsAt,
    warrantyStatus: endsAt.getTime() > Date.now() ? WARRANTY_STATUSES.ACTIVE : WARRANTY_STATUSES.EXPIRED,
  };
}

@Injectable()
export class ProductUnitsService {
  constructor(
    @Inject(DRIZZLE) private readonly db: DrizzleDB,
    private readonly queryBuilderService: QueryBuilderService,
  ) {}

  public async list(queryParams: QueryParams) {
    const { keyword, ...rest } = queryParams;
    const filterParams: QueryParams = { ...rest };
    for (const key of CUSTOM_FILTER_KEYS) delete filterParams[key];

    const additionalConditions = this.buildConditions(keyword, queryParams);

    const result = await this.queryBuilderService.execute<UnitRow>(productUnits, filterParams, {
      filtering: true,
      sorting: true,
      pagination: true,
      additionalConditions,
      columns: LIST_COLUMNS,
      withRelations: {
        contractItem: {
          columns: { id: true, title: true },
          with: {
            product: { columns: { code: true, title: true } },
            productDimension: {
              columns: { id: true, length: true, depth: true, diameter: true, height: true },
            },
            contract: {
              columns: CONTRACT_COLUMNS,
              with: { customer: { columns: CUSTOMER_COLUMNS } },
            },
          },
        },
        customerReceptionItems: {
          columns: { notes: true },
          with: {
            customerReception: { columns: { id: true, code: true, legacyNumber: true, receivedAt: true } },
            customerReturnItem: { columns: { id: true } },
          },
        },
      },
    });

    return {
      ...result,
      data: result.data.map((row) => this.toResponse(row as UnitRow)),
    };
  }

  public async get(id: string) {
    const unit = await this.db.query.productUnits.findFirst({
      where: eq(productUnits.id, id),
      columns: { ...LIST_COLUMNS },
      with: {
        createdBy: { columns: USER_COLUMNS },
        contractItem: {
          columns: {
            id: true,
            title: true,
            notes: true,
            quantity: true,
            cancelledAt: true,
            cancellationReason: true,
            previousVersionId: true,
          },
          with: {
            product: { columns: { code: true, title: true } },
            productDimension: {
              columns: { id: true, length: true, depth: true, diameter: true, height: true },
            },
            nextVersions: { columns: { id: true, cancelledAt: true } },
            contract: {
              columns: {
                ...CONTRACT_COLUMNS,
                legacyWorkOrderNumber: true,
                startedAt: true,
                completedAt: true,
                cancelledAt: true,
                deliveryTime: true,
              },
              with: {
                customer: { columns: { ...CUSTOMER_COLUMNS, phone: true } },
                deliveryAddress: { columns: { id: true, addressLine: true, cityId: true, countryId: true } },
              },
            },
          },
        },
        customerReceptionItems: {
          columns: { notes: true },
          with: {
            customerReception: { columns: { id: true, code: true, legacyNumber: true, receivedAt: true } },
            customerReturnItem: { columns: { id: true } },
          },
        },
      },
    });

    if (!unit) {
      throw new NotFoundException(translate(`Product unit with ID ${id} does not exist.`, `لا توجد معدّة بالمعرف ${id}.`));
    }

    return this.toResponse(unit as unknown as UnitRow);
  }

  private buildConditions(keyword: QueryParams['keyword'], queryParams: QueryParams): SQL[] {
    const conditions: SQL[] = [];

    const keywordValue = firstValue(keyword);
    if (keywordValue) {
      const pattern = `%${keywordValue}%`;
      const matchingLines = this.db
        .select({ id: contractItems.id })
        .from(contractItems)
        .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
        .innerJoin(customers, eq(contracts.customerId, customers.id))
        .where(
          or(
            ilike(contracts.code, pattern),
            ilike(contracts.legacyNumber, pattern),
            ilike(contracts.legacyWorkOrderNumber, pattern),
            ilike(customers.name, pattern),
            ilike(contractItems.productCode, pattern),
          ),
        );
      conditions.push(
        or(
          ilike(productUnits.serialNumber, pattern),
          ilike(productUnits.supplierSerialNumber, pattern),
          inArray(productUnits.contractItemId, matchingLines),
        )!,
      );
    }

    const productCode = firstValue(queryParams.productCode);
    if (productCode) {
      conditions.push(
        inArray(
          productUnits.contractItemId,
          this.db.select({ id: contractItems.id }).from(contractItems).where(eq(contractItems.productCode, productCode)),
        ),
      );
    }

    const contractId = firstValue(queryParams.contractId);
    if (contractId) {
      conditions.push(
        inArray(
          productUnits.contractItemId,
          this.db.select({ id: contractItems.id }).from(contractItems).where(eq(contractItems.contractId, contractId)),
        ),
      );
    }

    const customerId = firstValue(queryParams.customerId);
    if (customerId) {
      conditions.push(
        inArray(
          productUnits.contractItemId,
          this.db
            .select({ id: contractItems.id })
            .from(contractItems)
            .innerJoin(contracts, eq(contractItems.contractId, contracts.id))
            .where(eq(contracts.customerId, customerId)),
        ),
      );
    }

    const state = firstValue(queryParams.state);
    if (state && PRODUCT_UNIT_STATE_VALUES.includes(state as ProductUnitState)) {
      if (state === PRODUCT_UNIT_STATES.CANCELLED) {
        conditions.push(isNotNull(productUnits.cancelledAt));
      } else if (state === PRODUCT_UNIT_STATES.RECEIVED) {
        conditions.push(and(isNull(productUnits.cancelledAt), isNotNull(productUnits.customerReceivedAt))!);
      } else {
        conditions.push(and(isNull(productUnits.cancelledAt), isNull(productUnits.customerReceivedAt))!);
      }
    }

    const received = firstValue(queryParams.received);
    if (received === 'true') conditions.push(isNotNull(productUnits.customerReceivedAt));
    if (received === 'false') conditions.push(isNull(productUnits.customerReceivedAt));

    const warrantyStatus = firstValue(queryParams.warrantyStatus);
    if (warrantyStatus && WARRANTY_STATUS_VALUES.includes(warrantyStatus as WarrantyStatus)) {
      const endsAt = sql`${productUnits.warrantyStartedAt} + (${PRODUCT_WARRANTY_YEARS}::int * interval '1 year')`;
      if (warrantyStatus === WARRANTY_STATUSES.NOT_STARTED) {
        conditions.push(isNull(productUnits.warrantyStartedAt));
      } else if (warrantyStatus === WARRANTY_STATUSES.ACTIVE) {
        conditions.push(and(isNotNull(productUnits.warrantyStartedAt), sql`${endsAt} > now()`)!);
      } else {
        conditions.push(and(isNotNull(productUnits.warrantyStartedAt), sql`${endsAt} <= now()`)!);
      }
    }

    return conditions;
  }

  private toResponse(row: UnitRow) {
    const { contractItem, customerReceptionItems, ...unit } = row;
    const { customer, ...contract } = contractItem.contract;
    const dimension = contractItem.productDimension;
    const openReceptionItem = (customerReceptionItems ?? []).find((item) => !item.customerReturnItem) ?? null;
    const reception = openReceptionItem?.customerReception ?? null;

    return {
      ...unit,
      state: resolveState(unit),
      ...resolveWarranty(unit.warrantyStartedAt),
      contractItem: {
        id: contractItem.id,
        title: contractItem.title,
        ...(contractItem.quantity !== undefined
          ? {
              notes: contractItem.notes ?? null,
              quantity: Number(contractItem.quantity),
              cancelledAt: contractItem.cancelledAt ?? null,
              cancellationReason: contractItem.cancellationReason ?? null,
              previousVersionId: contractItem.previousVersionId ?? null,
              nextVersions: contractItem.nextVersions ?? [],
            }
          : {}),
      },
      product: contractItem.product,
      productDimension: dimension
        ? {
            id: dimension.id,
            length: toNullableNumber(dimension.length),
            depth: toNullableNumber(dimension.depth),
            diameter: toNullableNumber(dimension.diameter),
            height: Number(dimension.height),
          }
        : null,
      contract,
      customer,
      reception: reception
        ? {
            id: reception.id,
            code: reception.code,
            legacyNumber: reception.legacyNumber,
            receivedAt: reception.receivedAt,
            notes: openReceptionItem?.notes ?? null,
          }
        : null,
    };
  }
}
