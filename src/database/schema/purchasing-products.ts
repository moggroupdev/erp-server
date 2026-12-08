import { relations, sql } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, integer, index, foreignKey, check, unique } from 'drizzle-orm/pg-core';
import { createdAt, lineItemTypeEnum, numeric, nonNegativeQuantityCheck, positiveQuantityCheck } from './common';
import { users } from './users';
import { suppliers } from './suppliers';
import { contractItems } from './contracts';
import { productUnits } from './product-units';
import { supplierInvoices } from './supplier-invoices';
import { LINE_ITEM_TYPES } from 'src/utils/constants';

export const productPurchaseOrders = pgTable(
  'product_purchase_orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').unique().notNull(), // Format: PPO-00000001
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => suppliers.id),
    totalAmount: numeric('total_amount').notNull(), // @CACHING_APP_SYNCED - SUM(quantity_ordered * unit_price) from product_purchase_order_items
    completedAt: timestamp('completed_at', { withTimezone: true }), // @CACHING_APP_SYNCED - Set when every ordered unit has a linked product_purchase_receipt_items row
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    notes: text('notes'),
    createdAt,
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    index('ppo_supplier_id_idx').on(table.supplierId),
    index('ppo_created_at_idx').on(table.createdAt),
    index('ppo_created_by_idx').on(table.createdBy),
    index('ppo_completed_at_idx').on(table.completedAt),
    index('ppo_cancelled_at_idx').on(table.cancelledAt),
    check('ppo_completed_cancelled_exclusive', sql`${table.completedAt} IS NULL OR ${table.cancelledAt} IS NULL`),
    nonNegativeQuantityCheck('ppo_total_amount_non_negative', table.totalAmount),
  ],
);

export const productPurchaseOrderItems = pgTable(
  'product_purchase_order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productPurchaseOrderId: uuid('product_purchase_order_id').notNull(),
    contractItemId: uuid('contract_item_id').notNull(),
    // Discriminator for composite FK to contract_items(id, item_type); always 'product'
    contractItemType: lineItemTypeEnum('contract_item_type').notNull().default(LINE_ITEM_TYPES.PRODUCT),
    quantityOrdered: integer('quantity_ordered').notNull(),
    unitPrice: numeric('unit_price').notNull(),
    notes: text('notes'),
  },
  (table) => [
    foreignKey({
      name: 'ppoi_ppo_id_fk',
      columns: [table.productPurchaseOrderId],
      foreignColumns: [productPurchaseOrders.id],
    }),
    foreignKey({
      name: 'ppoi_contract_item_fk',
      columns: [table.contractItemId, table.contractItemType],
      foreignColumns: [contractItems.id, contractItems.itemType],
    }),
    index('ppoi_ppo_id_idx').on(table.productPurchaseOrderId),
    index('ppoi_contract_item_id_idx').on(table.contractItemId),
    unique('ppoi_ppo_contract_item_unique').on(table.productPurchaseOrderId, table.contractItemId),
    check('ppoi_contract_item_type_product', sql`${table.contractItemType} = 'product'`),
    check('ppoi_quantity_ordered_positive', sql`${table.quantityOrdered} > 0`),
    positiveQuantityCheck('ppoi_unit_price_positive', table.unitPrice),
  ],
);

export const productPurchaseReceipts = pgTable(
  'product_purchase_receipts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').unique().notNull(), // Format: PPR-00000001
    productPurchaseOrderId: uuid('product_purchase_order_id').notNull(),
    receivedAt: timestamp('received_at', { withTimezone: true }),
    receivedBy: uuid('received_by').references(() => users.id),
    notes: text('notes'),
    createdAt,
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    foreignKey({
      name: 'ppr_ppo_id_fk',
      columns: [table.productPurchaseOrderId],
      foreignColumns: [productPurchaseOrders.id],
    }),
    index('ppr_ppo_id_idx').on(table.productPurchaseOrderId),
    index('ppr_received_at_idx').on(table.receivedAt),
    index('ppr_received_by_idx').on(table.receivedBy),
    index('ppr_created_at_idx').on(table.createdAt),
    index('ppr_created_by_idx').on(table.createdBy),
  ],
);

export const productPurchaseReceiptItems = pgTable(
  'product_purchase_receipt_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    productPurchaseReceiptId: uuid('product_purchase_receipt_id').notNull(),
    productPurchaseOrderItemId: uuid('product_purchase_order_item_id').notNull(),
    productUnitId: uuid('product_unit_id').notNull().unique(),
    inspectionNotes: text('inspection_notes'),
  },
  (table) => [
    foreignKey({
      name: 'ppri_receipt_id_fk',
      columns: [table.productPurchaseReceiptId],
      foreignColumns: [productPurchaseReceipts.id],
    }),
    foreignKey({
      name: 'ppri_ppoi_id_fk',
      columns: [table.productPurchaseOrderItemId],
      foreignColumns: [productPurchaseOrderItems.id],
    }),
    foreignKey({
      name: 'ppri_product_unit_id_fk',
      columns: [table.productUnitId],
      foreignColumns: [productUnits.id],
    }),
    index('ppri_receipt_id_idx').on(table.productPurchaseReceiptId),
    index('ppri_ppoi_id_idx').on(table.productPurchaseOrderItemId),
  ],
);

// ============================== RELATIONS ==============================

export const productPurchaseOrdersRelations = relations(productPurchaseOrders, ({ one, many }) => ({
  supplier: one(suppliers, {
    fields: [productPurchaseOrders.supplierId],
    references: [suppliers.id],
  }),
  createdBy: one(users, {
    fields: [productPurchaseOrders.createdBy],
    references: [users.id],
    relationName: 'productPurchaseOrderCreatedBy',
  }),
  items: many(productPurchaseOrderItems),
  receipts: many(productPurchaseReceipts),
  invoices: many(supplierInvoices),
}));

export const productPurchaseOrderItemsRelations = relations(productPurchaseOrderItems, ({ one, many }) => ({
  productPurchaseOrder: one(productPurchaseOrders, {
    fields: [productPurchaseOrderItems.productPurchaseOrderId],
    references: [productPurchaseOrders.id],
  }),
  contractItem: one(contractItems, {
    fields: [productPurchaseOrderItems.contractItemId],
    references: [contractItems.id],
  }),
  receiptItems: many(productPurchaseReceiptItems),
}));

export const productPurchaseReceiptsRelations = relations(productPurchaseReceipts, ({ one, many }) => ({
  productPurchaseOrder: one(productPurchaseOrders, {
    fields: [productPurchaseReceipts.productPurchaseOrderId],
    references: [productPurchaseOrders.id],
  }),
  receivedBy: one(users, {
    fields: [productPurchaseReceipts.receivedBy],
    references: [users.id],
    relationName: 'productPurchaseReceiptReceivedBy',
  }),
  createdBy: one(users, {
    fields: [productPurchaseReceipts.createdBy],
    references: [users.id],
    relationName: 'productPurchaseReceiptCreatedBy',
  }),
  items: many(productPurchaseReceiptItems),
}));

export const productPurchaseReceiptItemsRelations = relations(productPurchaseReceiptItems, ({ one }) => ({
  productPurchaseReceipt: one(productPurchaseReceipts, {
    fields: [productPurchaseReceiptItems.productPurchaseReceiptId],
    references: [productPurchaseReceipts.id],
  }),
  productPurchaseOrderItem: one(productPurchaseOrderItems, {
    fields: [productPurchaseReceiptItems.productPurchaseOrderItemId],
    references: [productPurchaseOrderItems.id],
  }),
  productUnit: one(productUnits, {
    fields: [productPurchaseReceiptItems.productUnitId],
    references: [productUnits.id],
  }),
}));
