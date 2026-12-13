import { relations, sql } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, index, check, unique } from 'drizzle-orm/pg-core';
import {
  createdAt,
  numeric,
  percentage,
  offerStatusEnum,
  negotiationPartyEnum,
  nonNegativeQuantityCheck,
  positiveQuantityCheck,
  lineItemTypeEnum,
  lineItemShapeConstraints,
  materialUnitEnum,
} from './common';
import { inquiries } from './inquiries';
import { contracts } from './contracts';
import { products, productDimensions } from './products';
import { materials } from './materials';
import { users } from './users';
import { LINE_ITEM_TYPES } from 'src/utils/constants';

export const offers = pgTable(
  'offers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    inquiryId: uuid('inquiry_id')
      .notNull()
      .references(() => inquiries.id),
    status: offerStatusEnum('status').notNull().default('draft'),
    validUntil: timestamp('valid_until', { withTimezone: true }),
    totalAmount: numeric('total_amount').notNull(), // @CACHING_APP_SYNCED - SUM(quantity * unit_price) from offer_items
    discountPct: percentage('discount_pct'),
    notes: text('notes'),
    createdAt,
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    index('offers_inquiry_id_idx').on(table.inquiryId),
    index('offers_status_idx').on(table.status),
    index('offers_created_at_idx').on(table.createdAt),
    index('offers_created_by_idx').on(table.createdBy),
    nonNegativeQuantityCheck('offers_total_amount_non_negative', table.totalAmount),
    check(
      'offers_discount_pct_check',
      sql`${table.discountPct} IS NULL OR (${table.discountPct} >= 0 AND ${table.discountPct} <= 100)`,
    ),
  ],
);

export const offerItems = pgTable(
  'offer_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    offerId: uuid('offer_id')
      .notNull()
      .references(() => offers.id),
    itemType: lineItemTypeEnum('item_type').notNull().default(LINE_ITEM_TYPES.PRODUCT),
    productDimensionId: uuid('product_dimension_id').references(() => productDimensions.id),
    productCode: text('product_code').references(() => products.code), // @RFP_APP_CHECKED - Must match product_dimensions.product_code for product_dimension_id when item_type = product
    materialCode: text('material_code').references(() => materials.code),
    unitOfMeasurementSelected: materialUnitEnum('unit_of_measurement_selected'), // @APP_CHECKED - Required for material lines; must be the material's base unit or one of its conversions
    title: text('title'),
    notes: text('notes'),
    quantity: numeric('quantity').notNull().default(1),
    unitPrice: numeric('unit_price').notNull(), // @HISTORICAL_SNAPSHOT - Quoted price at offer creation
  },
  (table) => [
    index('offer_items_offer_id_idx').on(table.offerId),
    index('offer_items_product_dimension_id_idx').on(table.productDimensionId),
    index('offer_items_product_code_idx').on(table.productCode),
    index('offer_items_material_code_idx').on(table.materialCode),
    unique('offer_items_offer_material_unique').on(table.offerId, table.materialCode),
    positiveQuantityCheck('offer_items_quantity_positive', table.quantity),
    positiveQuantityCheck('offer_items_unit_price_positive', table.unitPrice),
    ...lineItemShapeConstraints(table, 'offer_items'),
  ],
);

export const offerNegotiations = pgTable(
  'offer_negotiations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    offerId: uuid('offer_id')
      .notNull()
      .references(() => offers.id),
    party: negotiationPartyEnum('party').notNull(),
    discountPct: percentage('discount_pct').notNull(), // @APP_CHECKED - When party = company, must not exceed the acting user's role.maxDiscountPct
    notes: text('notes'),
    createdAt,
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    index('offer_negotiations_offer_id_idx').on(table.offerId),
    index('offer_negotiations_created_by_idx').on(table.createdBy),
    index('offer_negotiations_created_at_idx').on(table.createdAt),
    check('offer_negotiations_discount_pct_check', sql`${table.discountPct} >= 0 AND ${table.discountPct} <= 100`),
  ],
);

// ============================== RELATIONS ==============================

export const offersRelations = relations(offers, ({ one, many }) => ({
  inquiry: one(inquiries, {
    fields: [offers.inquiryId],
    references: [inquiries.id],
  }),
  createdBy: one(users, {
    fields: [offers.createdBy],
    references: [users.id],
  }),
  items: many(offerItems),
  negotiations: many(offerNegotiations),
  contracts: many(contracts),
}));

export const offerItemsRelations = relations(offerItems, ({ one }) => ({
  offer: one(offers, {
    fields: [offerItems.offerId],
    references: [offers.id],
  }),
  productDimension: one(productDimensions, {
    fields: [offerItems.productDimensionId],
    references: [productDimensions.id],
  }),
  product: one(products, {
    fields: [offerItems.productCode],
    references: [products.code],
  }),
  material: one(materials, {
    fields: [offerItems.materialCode],
    references: [materials.code],
  }),
}));

export const offerNegotiationsRelations = relations(offerNegotiations, ({ one }) => ({
  offer: one(offers, {
    fields: [offerNegotiations.offerId],
    references: [offers.id],
  }),
  createdByUser: one(users, {
    fields: [offerNegotiations.createdBy],
    references: [users.id],
  }),
}));
