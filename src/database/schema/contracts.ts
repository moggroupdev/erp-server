import { relations, sql } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, index, check, uniqueIndex, type AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  numeric,
  createdAt,
  percentage,
  nonNegativeNullableQuantityCheck,
  positiveQuantityCheck,
  positiveNullableQuantityCheck,
  lineItemTypeEnum,
  lineItemShapeConstraints,
  materialUnitEnum,
} from './common';
import { customers, customerAddresses } from './customers';
import { products, productDimensions } from './products';
import { materials } from './materials';
import { inquiries } from './inquiries';
import { previews } from './previews';
import { offers } from './offers';
import { users } from './users';
import { customerReceptions, customerReceptionMaterialItems } from './customer-receptions';
import { customerReturns } from './customer-returns';
import { deliveries, deliveryMaterialItems } from './deliveries';
import { installations } from './installations';
import { productUnits } from './product-units';
import { productPurchaseOrderItems } from './purchasing-products';
import { materialPurchaseRequisitionItemContractItems } from './purchasing-materials';
import { LINE_ITEM_TYPES } from 'src/utils/constants';

// This represents the contract review between the customer and the company (An Order)
export const contracts = pgTable(
  'contracts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').unique().notNull(), // Format: CR-00000001
    legacyNumber: text('legacy_number').unique(), // @APP_CHECKED - Paper contract review number; null on ERP-native contract reviews
    legacyWorkOrderNumber: text('legacy_work_order_number').unique(), // @APP_CHECKED - Paper work order number; null on ERP-native contract reviews
    inquiryId: uuid('inquiry_id') // Nullable for legacy contract reviews only; required on normal create in the service
      .references(() => inquiries.id),
    customerId: uuid('customer_id') // @RFP_APP_CHECKED - Copy inquiries.customer_id when inquiry_id is set; entered directly when null. When delivery_address_id is set, it must belong to that customer
      .notNull()
      .references(() => customers.id),
    previewId: uuid('preview_id') // Nullable — some contract reviews are not from previews
      .unique()
      .references(() => previews.id),
    offerId: uuid('offer_id') // Nullable — some contract reviews are not from offers
      .unique()
      .references(() => offers.id),
    deliveryAddressId: uuid('delivery_address_id') // @APP_CHECKED - Null means factory fulfillment on ERP-native contract reviews; not recorded on legacy (legacy_number IS NOT NULL). When set, must belong to contracts.customer_id
      .references(() => customerAddresses.id),
    deliveryTime: timestamp('delivery_time', { withTimezone: true }), // Estimated delivery time
    totalAmount: numeric('total_amount'), // @CACHING_APP_SYNCED - SUM(quantity * unit_price) from contract_items where cancelled_at IS NULL; null when any active line has no unit_price
    discountPct: percentage('discount_pct'), // @APP_CHECKED - When offer_id is set, must match offers.discount_pct; when no offer, set directly on contract review creation
    // Contract review status can be deduced from these dates:
    startedAt: timestamp('started_at', { withTimezone: true }), // Work order start date (تاريخ بداية أمر الشغل)
    completedAt: timestamp('completed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }), // @APP_CHECKED - Set only via POST /contracts/:id/cancel; if started_at is in the future, stamped as started_at
    cancelledBy: uuid('cancelled_by').references(() => users.id), // @APP_CHECKED - Request user on cancel; null when not cancelled
    cancellationReason: text('cancellation_reason'), // @APP_CHECKED - Required trimmed non-empty reason on cancel; null when not cancelled
    notes: text('notes'),
    createdAt,
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    index('contracts_inquiry_id_idx').on(table.inquiryId),
    index('contracts_customer_id_idx').on(table.customerId),
    index('contracts_delivery_address_id_idx').on(table.deliveryAddressId),
    index('contracts_delivery_time_idx').on(table.deliveryTime),
    index('contracts_started_at_idx').on(table.startedAt),
    index('contracts_completed_at_idx').on(table.completedAt),
    index('contracts_cancelled_at_idx').on(table.cancelledAt),
    index('contracts_created_at_idx').on(table.createdAt),
    index('contracts_created_by_idx').on(table.createdBy),
    check('contracts_completed_cancelled_exclusive', sql`${table.completedAt} IS NULL OR ${table.cancelledAt} IS NULL`),
    check(
      'contracts_completed_after_started',
      sql`${table.completedAt} IS NULL OR ${table.startedAt} IS NULL OR ${table.completedAt} >= ${table.startedAt}`,
    ),
    check(
      'contracts_cancelled_after_started',
      sql`${table.cancelledAt} IS NULL OR ${table.startedAt} IS NULL OR ${table.cancelledAt} >= ${table.startedAt}`,
    ),
    nonNegativeNullableQuantityCheck('contracts_total_amount_non_negative', table.totalAmount),
    check(
      'contracts_discount_pct_check',
      sql`${table.discountPct} IS NULL OR (${table.discountPct} >= 0 AND ${table.discountPct} <= 100)`,
    ),
    check(
      'contracts_null_inquiry_no_preview_offer',
      sql`${table.inquiryId} IS NOT NULL OR (${table.previewId} IS NULL AND ${table.offerId} IS NULL)`,
    ),
    check(
      'contracts_legacy_number_nonblank',
      sql`${table.legacyNumber} IS NULL OR length(btrim(${table.legacyNumber})) > 0`,
    ),
    check(
      'contracts_legacy_wo_number_nonblank',
      sql`${table.legacyWorkOrderNumber} IS NULL OR length(btrim(${table.legacyWorkOrderNumber})) > 0`,
    ),
  ],
);

export const contractItems = pgTable(
  'contract_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    contractId: uuid('contract_id')
      .notNull()
      .references(() => contracts.id),
    itemType: lineItemTypeEnum('item_type').notNull().default(LINE_ITEM_TYPES.PRODUCT),
    productDimensionId: uuid('product_dimension_id').references(() => productDimensions.id),
    productCode: text('product_code').references(() => products.code), // @RFP_APP_CHECKED - Must match product_dimensions.product_code for product_dimension_id when item_type = product
    materialCode: text('material_code').references(() => materials.code),
    unitOfMeasurementSelected: materialUnitEnum('unit_of_measurement_selected'), // @APP_CHECKED - Required for material lines; must be the material's base unit or one of its conversions
    title: text('title'),
    notes: text('notes'),
    unitPrice: numeric('unit_price'), // @HISTORICAL_SNAPSHOT - Pre-discount quoted price; changes via cancel-and-replace only. @APP_CHECKED - Required on ERP-native contract reviews; nullable on legacy
    quantity: numeric('quantity').notNull().default(1),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id), // May differ from contract creator when lines are appended later
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: uuid('cancelled_by').references(() => users.id), // Null when cancelled via parent contract review cascade (cancelled_at only)
    cancellationReason: text('cancellation_reason'), // Set on the old row when cancelled or replaced
    previousVersionId: uuid('previous_version_id').references((): AnyPgColumn => contractItems.id), // Set on replacement rows only — cancel-and-replace history link
  },
  (table) => [
    index('contract_items_contract_id_idx').on(table.contractId),
    index('contract_items_product_dimension_id_idx').on(table.productDimensionId),
    index('contract_items_product_code_idx').on(table.productCode),
    index('contract_items_material_code_idx').on(table.materialCode),
    index('contract_items_created_by_idx').on(table.createdBy),
    index('contract_items_cancelled_at_idx').on(table.cancelledAt),
    index('contract_items_previous_version_id_idx').on(table.previousVersionId),
    uniqueIndex('contract_items_active_material_unique')
      .on(table.contractId, table.materialCode)
      .where(sql`${table.materialCode} IS NOT NULL AND ${table.cancelledAt} IS NULL`),
    positiveQuantityCheck('contract_items_quantity_positive', table.quantity),
    positiveNullableQuantityCheck('contract_items_unit_price_positive', table.unitPrice),
    ...lineItemShapeConstraints(table, 'contract_items'),
  ],
);

// ============================== RELATIONS ==============================

export const contractsRelations = relations(contracts, ({ one, many }) => ({
  inquiry: one(inquiries, {
    fields: [contracts.inquiryId],
    references: [inquiries.id],
  }),
  preview: one(previews, {
    fields: [contracts.previewId],
    references: [previews.id],
  }),
  offer: one(offers, {
    fields: [contracts.offerId],
    references: [offers.id],
  }),
  customer: one(customers, {
    fields: [contracts.customerId],
    references: [customers.id],
  }),
  deliveryAddress: one(customerAddresses, {
    fields: [contracts.deliveryAddressId],
    references: [customerAddresses.id],
  }),
  createdBy: one(users, {
    fields: [contracts.createdBy],
    references: [users.id],
    relationName: 'contractCreatedBy',
  }),
  cancelledByUser: one(users, {
    fields: [contracts.cancelledBy],
    references: [users.id],
    relationName: 'contractCancelledBy',
  }),
  items: many(contractItems),
  deliveries: many(deliveries),
  installations: many(installations),
  customerReceptions: many(customerReceptions),
  customerReturns: many(customerReturns),
}));

export const contractItemsRelations = relations(contractItems, ({ one, many }) => ({
  contract: one(contracts, {
    fields: [contractItems.contractId],
    references: [contracts.id],
  }),
  productDimension: one(productDimensions, {
    fields: [contractItems.productDimensionId],
    references: [productDimensions.id],
  }),
  product: one(products, {
    fields: [contractItems.productCode],
    references: [products.code],
  }),
  material: one(materials, {
    fields: [contractItems.materialCode],
    references: [materials.code],
  }),
  createdByUser: one(users, {
    fields: [contractItems.createdBy],
    references: [users.id],
    relationName: 'contractItemCreatedBy',
  }),
  cancelledByUser: one(users, {
    fields: [contractItems.cancelledBy],
    references: [users.id],
    relationName: 'contractItemCancelledBy',
  }),
  previousVersion: one(contractItems, {
    fields: [contractItems.previousVersionId],
    references: [contractItems.id],
    relationName: 'contractItemVersionChain',
  }),
  nextVersions: many(contractItems, {
    relationName: 'contractItemVersionChain',
  }),
  productUnits: many(productUnits),
  productPurchaseOrderItems: many(productPurchaseOrderItems),
  materialPurchaseRequisitionItemAllocations: many(materialPurchaseRequisitionItemContractItems),
  deliveryMaterialItems: many(deliveryMaterialItems),
  customerReceptionMaterialItems: many(customerReceptionMaterialItems),
}));
