import { relations, sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  index,
  foreignKey,
  check,
  unique,
  uniqueIndex,
  integer,
} from 'drizzle-orm/pg-core';
import {
  createdAt,
  numeric,
  nonNegativeQuantityCheck,
  positiveQuantityCheck,
  positiveNullableQuantityCheck,
  productionSubDepartmentEnum,
  materialUnitEnum,
  mpoDeliveryLocationEnum,
  mpoDeliveryTimingEnum,
  mpoPaymentEventEnum,
  mpoPaymentValueKindEnum,
  approvalGateColumns,
  approvalGateConstraints,
} from './common';
import { users } from './users';
import { suppliers } from './suppliers';
import { materials } from './materials';
import { contractItems } from './contracts';
import { inventoryTransactions } from './inventory-transactions';
import { supplierInvoices } from './supplier-invoices';
import { supplierQuotationItems } from './request-for-quotations';

export const materialPurchaseRequisitions = pgTable(
  'material_purchase_requisitions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').unique().notNull(), // Format: MPReq-00000001
    // @APP_CHECKED - When true, requisition is for stock (no production department); when false, production_sub_department is required
    forStock: boolean('for_stock').notNull().default(false),
    productionSubDepartment: productionSubDepartmentEnum('production_sub_department'),
    productionSubDepartmentManagerId: uuid('production_sub_department_manager_id'), // @HISTORICAL_SNAPSHOT - Manager at requisition create / sub-dept change; live assignment may change later; null when for_stock
    notes: text('notes'),
    ...approvalGateColumns('planning'),
    ...approvalGateColumns('inventoryControl'),
    ...approvalGateColumns('manager'),
    // @APP_CHECKED - Set only by the go-live script; flagged rows are read-only and excluded from live demand
    isPreGoLive: boolean('is_pre_go_live').notNull().default(false),
    createdAt,
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    foreignKey({
      name: 'mprq_psd_manager_id_fk',
      columns: [table.productionSubDepartmentManagerId],
      foreignColumns: [users.id],
    }),
    ...approvalGateConstraints(table, 'planning', 'mprq', users.id),
    ...approvalGateConstraints(table, 'inventoryControl', 'mprq', users.id),
    ...approvalGateConstraints(table, 'manager', 'mprq', users.id),
    check(
      'mprq_for_stock_department',
      sql`(
        ${table.forStock} = true
        AND ${table.productionSubDepartment} IS NULL
        AND ${table.productionSubDepartmentManagerId} IS NULL
      ) OR (
        ${table.forStock} = false
        AND ${table.productionSubDepartment} IS NOT NULL
      )`,
    ),
    index('mprq_production_sub_department_idx').on(table.productionSubDepartment),
    index('mprq_psd_manager_id_idx').on(table.productionSubDepartmentManagerId),
    index('mprq_for_stock_idx')
      .on(table.forStock)
      .where(sql`${table.forStock} = true`),
    index('mprq_created_at_idx').on(table.createdAt),
    index('mprq_created_by_idx').on(table.createdBy),
  ],
);

export const materialPurchaseRequisitionItems = pgTable(
  'material_purchase_requisition_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    materialPurchaseRequisitionId: uuid('material_purchase_requisition_id').notNull(),
    materialCode: text('material_code').notNull(),
    unitOfMeasurementSelected: materialUnitEnum('unit_of_measurement_selected').notNull(), // @APP_CHECKED - Must be the material's base unit or one of its conversions
    quantityRequested: numeric('quantity_requested').notNull(),
    notes: text('notes'),
  },
  (table) => [
    foreignKey({
      name: 'mprqi_mprq_id_fk',
      columns: [table.materialPurchaseRequisitionId],
      foreignColumns: [materialPurchaseRequisitions.id],
    }),
    foreignKey({
      name: 'mprqi_material_code_fk',
      columns: [table.materialCode],
      foreignColumns: [materials.code],
    }),
    index('mprqi_mprq_id_idx').on(table.materialPurchaseRequisitionId),
    index('mprqi_material_code_idx').on(table.materialCode),
    unique('mprqi_mprq_material_unique').on(table.materialPurchaseRequisitionId, table.materialCode),
    positiveQuantityCheck('mprqi_quantity_requested_positive', table.quantityRequested),
  ],
);

// Links requisition lines to the contract lines driving the demand; qty is informational only.
export const materialPurchaseRequisitionItemContractItems = pgTable(
  'material_purchase_requisition_item_contract_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    materialPurchaseRequisitionItemId: uuid('material_purchase_requisition_item_id').notNull(),
    contractItemId: uuid('contract_item_id').notNull(), // @APP_CHECKED - Contract review line must not be cancelled at link time; links are editable only before any requisition gate decision
    quantityAllocated: numeric('quantity_allocated'), // Optional, informational only, in the requisition line's unit_of_measurement_selected; not validated against quantity_requested
  },
  (table) => [
    foreignKey({
      name: 'mprqici_mprqi_id_fk',
      columns: [table.materialPurchaseRequisitionItemId],
      foreignColumns: [materialPurchaseRequisitionItems.id],
    }),
    foreignKey({
      name: 'mprqici_contract_item_id_fk',
      columns: [table.contractItemId],
      foreignColumns: [contractItems.id],
    }),
    index('mprqici_mprqi_id_idx').on(table.materialPurchaseRequisitionItemId),
    index('mprqici_contract_item_id_idx').on(table.contractItemId),
    unique('mprqici_mprqi_contract_item_unique').on(table.materialPurchaseRequisitionItemId, table.contractItemId),
    positiveNullableQuantityCheck('mprqici_quantity_allocated_positive', table.quantityAllocated),
  ],
);

export const materialPurchaseOrders = pgTable(
  'material_purchase_orders',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').unique().notNull(), // Format: MPO-00000001
    supplierId: uuid('supplier_id')
      .notNull()
      .references(() => suppliers.id),
    totalAmount: numeric('total_amount').notNull(), // @CACHING_APP_SYNCED - SUM(quantity_ordered * unit_price) from material_purchase_order_items
    deliveryLocation: mpoDeliveryLocationEnum('delivery_location'),
    deliveryTiming: mpoDeliveryTimingEnum('delivery_timing'),
    deliveryPeriodDays: integer('delivery_period_days'), // Days when delivery_timing is within_days; null when immediate
    completedAt: timestamp('completed_at', { withTimezone: true }), // @CACHING_APP_SYNCED - Set when all order lines are fully received across all receipts
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    notes: text('notes'),
    createdAt,
    updatedAt: timestamp('updated_at', { withTimezone: true }), // Null until the first successful update; set only by PATCH
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    index('mpo_supplier_id_idx').on(table.supplierId),
    index('mpo_completed_at_idx').on(table.completedAt),
    index('mpo_cancelled_at_idx').on(table.cancelledAt),
    index('mpo_created_at_idx').on(table.createdAt),
    index('mpo_created_by_idx').on(table.createdBy),
    check('mpo_completed_cancelled_exclusive', sql`${table.completedAt} IS NULL OR ${table.cancelledAt} IS NULL`),
    nonNegativeQuantityCheck('mpo_total_amount_non_negative', table.totalAmount),
    check(
      'mpo_delivery_terms_all_or_nothing',
      sql`(
        ${table.deliveryLocation} IS NULL
        AND ${table.deliveryTiming} IS NULL
        AND ${table.deliveryPeriodDays} IS NULL
      ) OR (
        ${table.deliveryLocation} IS NOT NULL
        AND ${table.deliveryTiming} IS NOT NULL
      )`,
    ),
    check(
      'mpo_delivery_period_days',
      sql`(
        ${table.deliveryTiming} IS NULL AND ${table.deliveryPeriodDays} IS NULL
      ) OR (
        ${table.deliveryTiming} = 'immediate' AND ${table.deliveryPeriodDays} IS NULL
      ) OR (
        ${table.deliveryTiming} = 'within_days' AND ${table.deliveryPeriodDays} > 0
      )`,
    ),
  ],
);

export const materialPurchaseOrderItems = pgTable(
  'material_purchase_order_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    materialPurchaseOrderId: uuid('material_purchase_order_id').notNull(),
    materialCode: text('material_code')
      .notNull()
      .references(() => materials.code),
    unitOfMeasurementSelected: materialUnitEnum('unit_of_measurement_selected').notNull(), // @APP_CHECKED - Must be the material's base unit or one of its conversions
    quantityOrdered: numeric('quantity_ordered').notNull(),
    unitPrice: numeric('unit_price').notNull(),
    supplierQuotationItemId: uuid('supplier_quotation_item_id'), // @APP_CHECKED - When set, RFQ must not be cancelled; quotation supplier must match the order
    notes: text('notes'),
  },
  (table) => [
    foreignKey({
      name: 'mpoi_mpo_id_fk',
      columns: [table.materialPurchaseOrderId],
      foreignColumns: [materialPurchaseOrders.id],
    }),
    foreignKey({
      name: 'mpoi_sqi_material_fk',
      columns: [table.supplierQuotationItemId, table.materialCode],
      foreignColumns: [supplierQuotationItems.id, supplierQuotationItems.materialCode],
    }),
    index('mpoi_mpo_id_idx').on(table.materialPurchaseOrderId),
    index('mpoi_material_code_idx').on(table.materialCode),
    index('mpoi_sqi_id_idx').on(table.supplierQuotationItemId),
    unique('mpoi_mpo_material_unique').on(table.materialPurchaseOrderId, table.materialCode),
    positiveQuantityCheck('mpoi_quantity_ordered_positive', table.quantityOrdered),
    positiveQuantityCheck('mpoi_unit_price_positive', table.unitPrice),
  ],
);

// Contractual payment slices. Percentages are of the VAT-inclusive grand total. Coverage of 100% is @APP_CHECKED.
export const materialPurchaseOrderPaymentTerms = pgTable(
  'material_purchase_order_payment_terms',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    materialPurchaseOrderId: uuid('material_purchase_order_id').notNull(),
    sequenceOrder: integer('sequence_order').notNull(), // @APP_CHECKED - Display order within the order
    event: mpoPaymentEventEnum('event').notNull(),
    offsetDays: integer('offset_days'), // Null for advance and on_receipt; days after receipt or invoice otherwise
    valueKind: mpoPaymentValueKindEnum('value_kind').notNull(),
    value: numeric('value'), // Null only for remainder; percentage of VAT-inclusive grand total, or a fixed amount
  },
  (table) => [
    foreignKey({
      name: 'mpopt_mpo_id_fk',
      columns: [table.materialPurchaseOrderId],
      foreignColumns: [materialPurchaseOrders.id],
    }),
    index('mpopt_mpo_id_idx').on(table.materialPurchaseOrderId),
    unique('mpopt_mpo_sequence_unique').on(table.materialPurchaseOrderId, table.sequenceOrder),
    check('mpopt_sequence_order_positive', sql`${table.sequenceOrder} > 0`),
    check(
      'mpopt_offset_days',
      sql`(
        ${table.event} IN ('advance', 'on_receipt') AND ${table.offsetDays} IS NULL
      ) OR (
        ${table.event} IN ('after_receipt', 'after_invoice') AND ${table.offsetDays} > 0
      )`,
    ),
    check(
      'mpopt_value',
      sql`(
        ${table.valueKind} = 'remainder' AND ${table.value} IS NULL
      ) OR (
        ${table.valueKind} = 'percentage' AND ${table.value} > 0 AND ${table.value} <= 100
      ) OR (
        ${table.valueKind} = 'fixed_amount' AND ${table.value} > 0
      )`,
    ),
    uniqueIndex('mpopt_one_advance')
      .on(table.materialPurchaseOrderId)
      .where(sql`${table.event} = 'advance'`),
    uniqueIndex('mpopt_one_on_receipt')
      .on(table.materialPurchaseOrderId)
      .where(sql`${table.event} = 'on_receipt'`),
    uniqueIndex('mpopt_one_remainder')
      .on(table.materialPurchaseOrderId)
      .where(sql`${table.valueKind} = 'remainder'`),
    uniqueIndex('mpopt_after_receipt_offset_unique')
      .on(table.materialPurchaseOrderId, table.offsetDays)
      .where(sql`${table.event} = 'after_receipt'`),
    uniqueIndex('mpopt_after_invoice_offset_unique')
      .on(table.materialPurchaseOrderId, table.offsetDays)
      .where(sql`${table.event} = 'after_invoice'`),
  ],
);

// Links MPO lines to requisition lines; qty required (unlike optional contract allocations).
export const materialPurchaseOrderItemRequisitionItems = pgTable(
  'material_purchase_order_item_requisition_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    materialPurchaseOrderItemId: uuid('material_purchase_order_item_id').notNull(),
    materialPurchaseRequisitionItemId: uuid('material_purchase_requisition_item_id').notNull(), // @APP_CHECKED - parent requisition must be fully approved; qty caps enforced in app
    quantityAllocated: numeric('quantity_allocated').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'mpoirqi_mpoi_id_fk',
      columns: [table.materialPurchaseOrderItemId],
      foreignColumns: [materialPurchaseOrderItems.id],
    }),
    foreignKey({
      name: 'mpoirqi_mprqi_id_fk',
      columns: [table.materialPurchaseRequisitionItemId],
      foreignColumns: [materialPurchaseRequisitionItems.id],
    }),
    index('mpoirqi_mpoi_id_idx').on(table.materialPurchaseOrderItemId),
    index('mpoirqi_mprqi_id_idx').on(table.materialPurchaseRequisitionItemId),
    unique('mpoirqi_mpoi_mprqi_unique').on(table.materialPurchaseOrderItemId, table.materialPurchaseRequisitionItemId),
    positiveQuantityCheck('mpoirqi_quantity_allocated_positive', table.quantityAllocated),
  ],
);

export const materialPurchaseReceipts = pgTable(
  'material_purchase_receipts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').unique().notNull(), // Format: MPR-00000001
    materialPurchaseOrderId: uuid('material_purchase_order_id').notNull(),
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
      name: 'mpr_mpo_id_fk',
      columns: [table.materialPurchaseOrderId],
      foreignColumns: [materialPurchaseOrders.id],
    }),
    index('mpr_mpo_id_idx').on(table.materialPurchaseOrderId),
    index('mpr_received_at_idx').on(table.receivedAt),
    index('mpr_received_by_idx').on(table.receivedBy),
    index('mpr_created_by_idx').on(table.createdBy),
    index('mpr_created_at_idx').on(table.createdAt),
  ],
);

export const materialPurchaseReceiptItems = pgTable(
  'material_purchase_receipt_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    materialPurchaseReceiptId: uuid('material_purchase_receipt_id').notNull(),
    materialPurchaseOrderItemId: uuid('material_purchase_order_item_id').notNull(),
    unitOfMeasurementSelected: materialUnitEnum('unit_of_measurement_selected').notNull(), // @APP_CHECKED - Must be the material's base unit or one of its conversions
    quantityReceived: numeric('quantity_received').notNull(),
    quantityRejected: numeric('quantity_rejected').notNull().default(0),
    // total received = quantityReceived + quantityRejected
    inspectionNotes: text('inspection_notes'),
  },
  (table) => [
    foreignKey({
      name: 'mpri_receipt_id_fk',
      columns: [table.materialPurchaseReceiptId],
      foreignColumns: [materialPurchaseReceipts.id],
    }),
    foreignKey({
      name: 'mpri_mpoi_id_fk',
      columns: [table.materialPurchaseOrderItemId],
      foreignColumns: [materialPurchaseOrderItems.id],
    }),
    index('mpri_receipt_id_idx').on(table.materialPurchaseReceiptId),
    index('mpri_mpoi_id_idx').on(table.materialPurchaseOrderItemId),
    unique('mpri_receipt_mpoi_unique').on(table.materialPurchaseReceiptId, table.materialPurchaseOrderItemId),
    nonNegativeQuantityCheck('mpri_quantity_received_non_negative', table.quantityReceived),
    nonNegativeQuantityCheck('mpri_quantity_rejected_non_negative', table.quantityRejected),
  ],
);

// ============================== RELATIONS ==============================

export const materialPurchaseRequisitionsRelations = relations(materialPurchaseRequisitions, ({ one, many }) => ({
  productionSubDepartmentManager: one(users, {
    fields: [materialPurchaseRequisitions.productionSubDepartmentManagerId],
    references: [users.id],
    relationName: 'materialPurchaseRequisitionProductionSubDepartmentManager',
  }),
  createdBy: one(users, {
    fields: [materialPurchaseRequisitions.createdBy],
    references: [users.id],
    relationName: 'materialPurchaseRequisitionCreatedBy',
  }),
  planningDecidedBy: one(users, {
    fields: [materialPurchaseRequisitions.planningDecidedBy],
    references: [users.id],
    relationName: 'materialPurchaseRequisitionPlanningDecidedBy',
  }),
  inventoryControlDecidedBy: one(users, {
    fields: [materialPurchaseRequisitions.inventoryControlDecidedBy],
    references: [users.id],
    relationName: 'materialPurchaseRequisitionInventoryControlDecidedBy',
  }),
  managerDecidedBy: one(users, {
    fields: [materialPurchaseRequisitions.managerDecidedBy],
    references: [users.id],
    relationName: 'materialPurchaseRequisitionManagerDecidedBy',
  }),
  items: many(materialPurchaseRequisitionItems),
}));

export const materialPurchaseRequisitionItemsRelations = relations(materialPurchaseRequisitionItems, ({ one, many }) => ({
  materialPurchaseRequisition: one(materialPurchaseRequisitions, {
    fields: [materialPurchaseRequisitionItems.materialPurchaseRequisitionId],
    references: [materialPurchaseRequisitions.id],
  }),
  material: one(materials, {
    fields: [materialPurchaseRequisitionItems.materialCode],
    references: [materials.code],
  }),
  orderItemAllocations: many(materialPurchaseOrderItemRequisitionItems),
  contractItemAllocations: many(materialPurchaseRequisitionItemContractItems),
}));

export const materialPurchaseOrdersRelations = relations(materialPurchaseOrders, ({ one, many }) => ({
  supplier: one(suppliers, {
    fields: [materialPurchaseOrders.supplierId],
    references: [suppliers.id],
  }),
  createdBy: one(users, {
    fields: [materialPurchaseOrders.createdBy],
    references: [users.id],
    relationName: 'materialPurchaseOrderCreatedBy',
  }),
  items: many(materialPurchaseOrderItems),
  paymentTerms: many(materialPurchaseOrderPaymentTerms),
  receipts: many(materialPurchaseReceipts),
  invoices: many(supplierInvoices),
}));

export const materialPurchaseOrderPaymentTermsRelations = relations(materialPurchaseOrderPaymentTerms, ({ one }) => ({
  materialPurchaseOrder: one(materialPurchaseOrders, {
    fields: [materialPurchaseOrderPaymentTerms.materialPurchaseOrderId],
    references: [materialPurchaseOrders.id],
  }),
}));

export const materialPurchaseOrderItemsRelations = relations(materialPurchaseOrderItems, ({ one, many }) => ({
  materialPurchaseOrder: one(materialPurchaseOrders, {
    fields: [materialPurchaseOrderItems.materialPurchaseOrderId],
    references: [materialPurchaseOrders.id],
  }),
  material: one(materials, {
    fields: [materialPurchaseOrderItems.materialCode],
    references: [materials.code],
  }),
  requisitionItemAllocations: many(materialPurchaseOrderItemRequisitionItems),
  receiptItems: many(materialPurchaseReceiptItems),
  supplierQuotationItem: one(supplierQuotationItems, {
    fields: [materialPurchaseOrderItems.supplierQuotationItemId],
    references: [supplierQuotationItems.id],
  }),
}));

export const materialPurchaseRequisitionItemContractItemsRelations = relations(
  materialPurchaseRequisitionItemContractItems,
  ({ one }) => ({
    materialPurchaseRequisitionItem: one(materialPurchaseRequisitionItems, {
      fields: [materialPurchaseRequisitionItemContractItems.materialPurchaseRequisitionItemId],
      references: [materialPurchaseRequisitionItems.id],
    }),
    contractItem: one(contractItems, {
      fields: [materialPurchaseRequisitionItemContractItems.contractItemId],
      references: [contractItems.id],
    }),
  }),
);

export const materialPurchaseOrderItemRequisitionItemsRelations = relations(
  materialPurchaseOrderItemRequisitionItems,
  ({ one }) => ({
    materialPurchaseOrderItem: one(materialPurchaseOrderItems, {
      fields: [materialPurchaseOrderItemRequisitionItems.materialPurchaseOrderItemId],
      references: [materialPurchaseOrderItems.id],
    }),
    materialPurchaseRequisitionItem: one(materialPurchaseRequisitionItems, {
      fields: [materialPurchaseOrderItemRequisitionItems.materialPurchaseRequisitionItemId],
      references: [materialPurchaseRequisitionItems.id],
    }),
  }),
);

export const materialPurchaseReceiptsRelations = relations(materialPurchaseReceipts, ({ one, many }) => ({
  materialPurchaseOrder: one(materialPurchaseOrders, {
    fields: [materialPurchaseReceipts.materialPurchaseOrderId],
    references: [materialPurchaseOrders.id],
  }),
  receivedBy: one(users, {
    fields: [materialPurchaseReceipts.receivedBy],
    references: [users.id],
    relationName: 'materialPurchaseReceiptReceivedBy',
  }),
  createdBy: one(users, {
    fields: [materialPurchaseReceipts.createdBy],
    references: [users.id],
    relationName: 'materialPurchaseReceiptCreatedBy',
  }),
  items: many(materialPurchaseReceiptItems),
  inventoryTransactions: many(inventoryTransactions),
}));

export const materialPurchaseReceiptItemsRelations = relations(materialPurchaseReceiptItems, ({ one }) => ({
  materialPurchaseReceipt: one(materialPurchaseReceipts, {
    fields: [materialPurchaseReceiptItems.materialPurchaseReceiptId],
    references: [materialPurchaseReceipts.id],
  }),
  materialPurchaseOrderItem: one(materialPurchaseOrderItems, {
    fields: [materialPurchaseReceiptItems.materialPurchaseOrderItemId],
    references: [materialPurchaseOrderItems.id],
  }),
}));
