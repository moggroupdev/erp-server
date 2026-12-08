import { pgTable, uuid, text, index, unique } from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import {
  createdAt,
  inquiryStatusEnum,
  lineItemTypeEnum,
  lineItemShapeConstraints,
  materialUnitEnum,
  numeric,
  positiveQuantityCheck,
} from './common';
import { users } from './users';
import { customers } from './customers';
import { products, productDimensions } from './products';
import { materials } from './materials';
import { offers } from './offers';
import { previews } from './previews';
import { contracts } from './contracts';
import { LINE_ITEM_TYPES } from 'src/utils/constants';

export const inquiries = pgTable(
  'inquiries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerId: uuid('customer_id')
      .notNull()
      .references(() => customers.id),
    status: inquiryStatusEnum('status').notNull().default('pending'),
    notes: text('notes'),
    createdAt,
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    index('inquiries_customer_id_idx').on(table.customerId),
    index('inquiries_status_idx').on(table.status),
    index('inquiries_created_at_idx').on(table.createdAt),
    index('inquiries_created_by_idx').on(table.createdBy),
  ],
);

export const inquiryItems = pgTable(
  'inquiry_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    inquiryId: uuid('inquiry_id')
      .notNull()
      .references(() => inquiries.id),
    itemType: lineItemTypeEnum('item_type').notNull().default(LINE_ITEM_TYPES.PRODUCT),
    productDimensionId: uuid('product_dimension_id').references(() => productDimensions.id),
    productCode: text('product_code').references(() => products.code), // @RFP_APP_CHECKED - Must match product_dimensions.product_code for product_dimension_id when item_type = product
    materialCode: text('material_code').references(() => materials.code),
    unitOfMeasurementSelected: materialUnitEnum('unit_of_measurement_selected'), // @APP_CHECKED - Required for material lines; must be the material's base unit or one of its conversions
    title: text('title'),
    notes: text('notes'),
    quantity: numeric('quantity').notNull().default(1),
  },
  (table) => [
    index('inquiry_items_inquiry_id_idx').on(table.inquiryId),
    index('inquiry_items_product_dimension_id_idx').on(table.productDimensionId),
    index('inquiry_items_product_code_idx').on(table.productCode),
    index('inquiry_items_material_code_idx').on(table.materialCode),
    unique('inquiry_items_inquiry_material_unique').on(table.inquiryId, table.materialCode),
    positiveQuantityCheck('inquiry_items_quantity_positive', table.quantity),
    ...lineItemShapeConstraints(table, 'inquiry_items'),
  ],
);

// ============================== RELATIONS ==============================

export const inquiriesRelations = relations(inquiries, ({ one, many }) => ({
  customer: one(customers, {
    fields: [inquiries.customerId],
    references: [customers.id],
  }),
  createdBy: one(users, {
    fields: [inquiries.createdBy],
    references: [users.id],
  }),
  items: many(inquiryItems),
  offers: many(offers),
  previews: many(previews),
  contracts: many(contracts),
}));

export const inquiryItemsRelations = relations(inquiryItems, ({ one }) => ({
  inquiry: one(inquiries, {
    fields: [inquiryItems.inquiryId],
    references: [inquiries.id],
  }),
  productDimension: one(productDimensions, {
    fields: [inquiryItems.productDimensionId],
    references: [productDimensions.id],
  }),
  product: one(products, {
    fields: [inquiryItems.productCode],
    references: [products.code],
  }),
  material: one(materials, {
    fields: [inquiryItems.materialCode],
    references: [materials.code],
  }),
}));
