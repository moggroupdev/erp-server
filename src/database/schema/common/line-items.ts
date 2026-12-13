import { sql } from 'drizzle-orm';
import { check, type AnyPgColumn } from 'drizzle-orm/pg-core';

/** Shape + product whole-quantity CHECKs for inquiry/offer/contract line tables. */
export function lineItemShapeConstraints(
  table: {
    itemType: AnyPgColumn;
    productDimensionId: AnyPgColumn;
    productCode: AnyPgColumn;
    materialCode: AnyPgColumn;
    unitOfMeasurementSelected: AnyPgColumn;
    quantity: AnyPgColumn;
  },
  namePrefix: string,
) {
  return [
    check(
      `${namePrefix}_item_shape`,
      sql`(
        (${table.itemType} = 'product'
          AND ${table.productDimensionId} IS NOT NULL
          AND ${table.productCode} IS NOT NULL
          AND ${table.materialCode} IS NULL
          AND ${table.unitOfMeasurementSelected} IS NULL)
        OR
        (${table.itemType} = 'material'
          AND ${table.materialCode} IS NOT NULL
          AND ${table.unitOfMeasurementSelected} IS NOT NULL
          AND ${table.productDimensionId} IS NULL
          AND ${table.productCode} IS NULL)
      )`,
    ),
    check(
      `${namePrefix}_product_quantity_whole`,
      sql`${table.itemType} <> 'product' OR ${table.quantity} = trunc(${table.quantity})`,
    ),
  ];
}
