import { pgTable, uuid, text, index, check, foreignKey } from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { createdAt, inventoryTransactionTypeEnum, materialUnitEnum, numeric, positiveQuantityCheck } from './common';
import { users } from './users';
import { materialPurchaseReceipts } from './purchasing-materials';
import { productionPlanItems } from './production-plans';
import { materials } from './materials';
import { maintenanceOrders } from './maintenance-orders';
import { outsourcingOrders, outsourcingReceipts } from './outsourcing';
import { contracts } from './contracts';

export const inventoryTransactions = pgTable(
  'inventory_transactions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').unique().notNull(), // Format: IVT-00000001
    legacyNumber: text('legacy_number'), // @APP_CHECKED - required on create; null allowed for legacy/migrated rows
    transactionType: inventoryTransactionTypeEnum('transaction_type').notNull(),
    notes: text('notes'),
    // Sources - one source event per transaction; the source must match transaction_type (DB-checked below)
    materialPurchaseReceiptId: uuid('material_purchase_receipt_id'),
    outsourcingReceiptId: uuid('outsourcing_receipt_id'),
    outsourcingOrderId: uuid('outsourcing_order_id'),
    maintenanceOrderId: uuid('maintenance_order_id'),
    productionPlanItemId: uuid('production_plan_item_id'),
    contractId: uuid('contract_id'), // Contract-sourced issue/return for sold material lines
    createdAt,
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    foreignKey({
      name: 'inv_tx_mpr_id_fk',
      columns: [table.materialPurchaseReceiptId],
      foreignColumns: [materialPurchaseReceipts.id],
    }),
    foreignKey({
      name: 'inv_tx_mo_id_fk',
      columns: [table.maintenanceOrderId],
      foreignColumns: [maintenanceOrders.id],
    }),
    foreignKey({
      name: 'inv_tx_oso_id_fk',
      columns: [table.outsourcingOrderId],
      foreignColumns: [outsourcingOrders.id],
    }),
    foreignKey({
      name: 'inv_tx_osr_id_fk',
      columns: [table.outsourcingReceiptId],
      foreignColumns: [outsourcingReceipts.id],
    }),
    foreignKey({
      name: 'inv_tx_pp_item_id_fk',
      columns: [table.productionPlanItemId],
      foreignColumns: [productionPlanItems.id],
    }),
    foreignKey({
      name: 'inv_tx_contract_id_fk',
      columns: [table.contractId],
      foreignColumns: [contracts.id],
    }),
    index('inventory_transactions_legacy_number_idx').on(table.legacyNumber),
    index('inventory_transactions_transaction_type_idx').on(table.transactionType),
    index('inventory_transactions_created_at_idx').on(table.createdAt),
    index('inventory_transactions_created_by_idx').on(table.createdBy),
    index('inv_tx_mpr_id_idx').on(table.materialPurchaseReceiptId),
    index('inv_tx_mo_id_idx').on(table.maintenanceOrderId),
    index('inv_tx_oso_id_idx').on(table.outsourcingOrderId),
    index('inv_tx_osr_id_idx').on(table.outsourcingReceiptId),
    index('inv_tx_pp_item_id_idx').on(table.productionPlanItemId),
    index('inv_tx_contract_id_idx').on(table.contractId),
    check(
      'inv_tx_source_non_conflicting',
      // This check ensures that only one source is specified for the inventory transaction
      sql`num_nonnulls(${table.materialPurchaseReceiptId}, ${table.maintenanceOrderId}, ${table.outsourcingOrderId}, ${table.outsourcingReceiptId}, ${table.productionPlanItemId}, ${table.contractId}) <= 1`,
    ),
    check(
      'inv_tx_receipt_source_type_match',
      sql`num_nonnulls(${table.materialPurchaseReceiptId}, ${table.outsourcingReceiptId}) = 0 OR ${table.transactionType} = 'receipt'`,
    ),
    check(
      'inv_tx_issue_source_type_match',
      sql`num_nonnulls(${table.maintenanceOrderId}, ${table.outsourcingOrderId}, ${table.productionPlanItemId}) = 0 OR ${table.transactionType} = 'issue'`,
    ),
    check(
      'inv_tx_contract_source_type_match',
      sql`${table.contractId} IS NULL OR ${table.transactionType} IN ('issue', 'return')`,
    ),
  ],
);

export const inventoryTransactionItems = pgTable(
  'inventory_transaction_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    transactionId: uuid('transaction_id').notNull(),
    materialCode: text('material_code')
      .notNull()
      .references(() => materials.code),
    unitOfMeasurementSelected: materialUnitEnum('unit_of_measurement_selected').notNull(), // @APP_CHECKED - Must be the material's base unit or one of its conversions
    quantity: numeric('quantity').notNull(),
    unitPrice: numeric('unit_price').notNull(), // @HISTORICAL_SNAPSHOT - Set at transaction time; rewritten only by posted MPO line correction (`PATCH .../items/:itemId`)
  },
  (table) => [
    foreignKey({
      name: 'inv_tx_items_tx_id_fk',
      columns: [table.transactionId],
      foreignColumns: [inventoryTransactions.id],
    }),
    index('inv_tx_items_transaction_id_idx').on(table.transactionId),
    index('inv_tx_items_material_code_idx').on(table.materialCode),
    positiveQuantityCheck('inv_tx_items_quantity_positive', table.quantity),
    positiveQuantityCheck('inv_tx_items_unit_price_positive', table.unitPrice),
  ],
);

// ============================== RELATIONS ==============================

export const inventoryTransactionsRelations = relations(inventoryTransactions, ({ one, many }) => ({
  createdBy: one(users, {
    fields: [inventoryTransactions.createdBy],
    references: [users.id],
    relationName: 'inventoryTransactionCreatedBy',
  }),
  materialPurchaseReceipt: one(materialPurchaseReceipts, {
    fields: [inventoryTransactions.materialPurchaseReceiptId],
    references: [materialPurchaseReceipts.id],
  }),
  maintenanceOrder: one(maintenanceOrders, {
    fields: [inventoryTransactions.maintenanceOrderId],
    references: [maintenanceOrders.id],
  }),
  outsourcingOrder: one(outsourcingOrders, {
    fields: [inventoryTransactions.outsourcingOrderId],
    references: [outsourcingOrders.id],
  }),
  outsourcingReceipt: one(outsourcingReceipts, {
    fields: [inventoryTransactions.outsourcingReceiptId],
    references: [outsourcingReceipts.id],
  }),
  productionPlanItem: one(productionPlanItems, {
    fields: [inventoryTransactions.productionPlanItemId],
    references: [productionPlanItems.id],
  }),
  contract: one(contracts, {
    fields: [inventoryTransactions.contractId],
    references: [contracts.id],
  }),
  items: many(inventoryTransactionItems),
}));

export const inventoryTransactionItemsRelations = relations(inventoryTransactionItems, ({ one }) => ({
  transaction: one(inventoryTransactions, {
    fields: [inventoryTransactionItems.transactionId],
    references: [inventoryTransactions.id],
  }),
  material: one(materials, {
    fields: [inventoryTransactionItems.materialCode],
    references: [materials.code],
  }),
}));
