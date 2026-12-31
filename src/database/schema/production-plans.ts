import { relations, sql } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, check, index, foreignKey, unique, uniqueIndex, integer } from 'drizzle-orm/pg-core';
import {
  createdAt,
  materialUnitEnum,
  nonNegativeNullableQuantityCheck,
  numeric,
  positiveQuantityCheck,
  productionSubDepartmentEnum,
} from './common';
import { contracts, contractItems } from './contracts';
import { inventoryTransactions } from './inventory-transactions';
import { productUnits } from './product-units';
import { users } from './users';

// One living production plan per production sub-department.
export const productionPlans = pgTable('production_plans', {
  id: uuid('id').defaultRandom().primaryKey(),
  code: text('code').unique().notNull(), // Format: PPL-00000001
  productionSubDepartment: productionSubDepartmentEnum('production_sub_department').notNull().unique(),
  notes: text('notes'),
});

export const productionPlanBatches = pgTable(
  'production_plan_batches',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    planId: uuid('plan_id').notNull(),
    contractId: uuid('contract_id').notNull(), // @APP_CHECKED - Customer is contracts.customer_id; work-order date is contracts.started_at
    batchNumber: integer('batch_number').notNull().default(1),
    plannedDeliveryDate: timestamp('planned_delivery_date', { withTimezone: true }), // Factory planned delivery date; null = undated
    currentAction: text('current_action'),
    notes: text('notes'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: uuid('cancelled_by'), // @APP_CHECKED - Request user on cancel; null when not cancelled
    cancellationReason: text('cancellation_reason'), // @APP_CHECKED - Required trimmed non-empty reason on cancel; null when not cancelled
    carriedOverFromBatchId: uuid('carried_over_from_batch_id'), // @APP_CHECKED - Set only on carry-over; parent must be another batch on the same plan and contract. Null when created by Add batch. Older carry-over batches may stay null
    createdAt,
    createdBy: uuid('created_by').notNull(),
  },
  (table) => [
    foreignKey({
      name: 'ppb_plan_id_fk',
      columns: [table.planId],
      foreignColumns: [productionPlans.id],
    }),
    foreignKey({
      name: 'ppb_contract_id_fk',
      columns: [table.contractId],
      foreignColumns: [contracts.id],
    }),
    foreignKey({
      name: 'ppb_cancelled_by_fk',
      columns: [table.cancelledBy],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: 'ppb_created_by_fk',
      columns: [table.createdBy],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: 'ppb_carried_over_from_fk',
      columns: [table.carriedOverFromBatchId],
      foreignColumns: [table.id],
    }),
    index('ppb_plan_id_idx').on(table.planId),
    index('ppb_contract_id_idx').on(table.contractId),
    index('ppb_planned_delivery_date_idx').on(table.plannedDeliveryDate),
    index('ppb_cancelled_at_idx').on(table.cancelledAt),
    index('ppb_cancelled_by_idx').on(table.cancelledBy),
    index('ppb_created_by_idx').on(table.createdBy),
    index('ppb_carried_over_from_batch_id_idx').on(table.carriedOverFromBatchId),
    unique('ppb_id_plan_id_unique').on(table.id, table.planId),
    uniqueIndex('ppb_plan_contract_batch_active_unique')
      .on(table.planId, table.contractId, table.batchNumber)
      .where(sql`${table.cancelledAt} IS NULL`),
    check('ppb_batch_number_positive', sql`${table.batchNumber} > 0`),
    check(
      'ppb_carried_over_from_not_self',
      sql`${table.carriedOverFromBatchId} IS NULL OR ${table.carriedOverFromBatchId} <> ${table.id}`,
    ),
    check(
      'ppb_cancel_pair',
      sql`(
        ${table.cancelledAt} IS NULL
        AND ${table.cancelledBy} IS NULL
        AND ${table.cancellationReason} IS NULL
      ) OR (
        ${table.cancelledAt} IS NOT NULL
        AND ${table.cancelledBy} IS NOT NULL
        AND ${table.cancellationReason} IS NOT NULL
        AND length(btrim(${table.cancellationReason})) > 0
      )`,
    ),
  ],
);

export const productionPlanItems = pgTable(
  'production_plan_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    batchId: uuid('batch_id').notNull(),
    planId: uuid('plan_id').notNull(), // @COMPOSITE_FK_INTEGRITY_COPY - Must equal production_plan_batches.plan_id for batch_id
    productUnitId: uuid('product_unit_id').notNull(), // @APP_CHECKED - Must belong to the batch contract; manufactured product; not cancelled
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completedBy: uuid('completed_by'), // @APP_CHECKED - Request user when completing; null when not completed. Older completed rows may stay null
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: uuid('cancelled_by'), // @APP_CHECKED - Request user when cancelled from a production plan; null when not cancelled, on contract-review cascade, or on older cancelled rows
    carriedOverAt: timestamp('carried_over_at', { withTimezone: true }),
    carriedOverBy: uuid('carried_over_by'), // @APP_CHECKED - Request user on carry-over; null when not carried over. Older carried-over rows may stay null
    notes: text('notes'),
  },
  (table) => [
    foreignKey({
      name: 'ppi_batch_id_fk',
      columns: [table.batchId],
      foreignColumns: [productionPlanBatches.id],
    }),
    foreignKey({
      name: 'ppi_batch_plan_fk',
      columns: [table.batchId, table.planId],
      foreignColumns: [productionPlanBatches.id, productionPlanBatches.planId],
    }),
    foreignKey({
      name: 'ppi_product_unit_id_fk',
      columns: [table.productUnitId],
      foreignColumns: [productUnits.id],
    }),
    foreignKey({
      name: 'ppi_completed_by_fk',
      columns: [table.completedBy],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: 'ppi_cancelled_by_fk',
      columns: [table.cancelledBy],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: 'ppi_carried_over_by_fk',
      columns: [table.carriedOverBy],
      foreignColumns: [users.id],
    }),
    index('ppi_batch_id_idx').on(table.batchId),
    index('ppi_plan_id_idx').on(table.planId),
    index('ppi_product_unit_id_idx').on(table.productUnitId),
    index('ppi_completed_at_idx').on(table.completedAt),
    index('ppi_completed_by_idx').on(table.completedBy),
    index('ppi_cancelled_at_idx').on(table.cancelledAt),
    index('ppi_cancelled_by_idx').on(table.cancelledBy),
    index('ppi_carried_over_at_idx').on(table.carriedOverAt),
    index('ppi_carried_over_by_idx').on(table.carriedOverBy),
    unique('ppi_batch_product_unit_unique').on(table.batchId, table.productUnitId),
    uniqueIndex('ppi_plan_unit_active_unique')
      .on(table.planId, table.productUnitId)
      .where(sql`${table.cancelledAt} IS NULL AND ${table.carriedOverAt} IS NULL`),
    check(
      'ppi_terminal_exclusive',
      sql`(
        (${table.completedAt} IS NOT NULL)::int
        + (${table.cancelledAt} IS NOT NULL)::int
        + (${table.carriedOverAt} IS NOT NULL)::int
      ) <= 1`,
    ),
    // Actor cannot exist without its timestamp. Timestamp without actor is allowed for older rows and contract-review cascade.
    check('ppi_completed_by_requires_at', sql`${table.completedBy} IS NULL OR ${table.completedAt} IS NOT NULL`),
    check('ppi_cancelled_by_requires_at', sql`${table.cancelledBy} IS NULL OR ${table.cancelledAt} IS NOT NULL`),
    check('ppi_carried_over_by_requires_at', sql`${table.carriedOverBy} IS NULL OR ${table.carriedOverAt} IS NOT NULL`),
  ],
);

// Manufactured-material quantities planned on a batch. Quantity is in unit_of_measurement_selected.
export const productionPlanMaterialItems = pgTable(
  'production_plan_material_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    batchId: uuid('batch_id').notNull(),
    planId: uuid('plan_id').notNull(), // @COMPOSITE_FK_INTEGRITY_COPY - Must equal production_plan_batches.plan_id for batch_id
    contractItemId: uuid('contract_item_id').notNull(), // @APP_CHECKED - Must be an active material line on the batch contract; material_type = manufactured_material
    quantity: numeric('quantity').notNull(),
    completedQuantity: numeric('completed_quantity'), // @APP_CHECKED - Progress on this line; required when carried over; equals quantity when completed
    unitOfMeasurementSelected: materialUnitEnum('unit_of_measurement_selected').notNull(), // @APP_CHECKED - Must be the material's base unit or one of its conversions
    completedAt: timestamp('completed_at', { withTimezone: true }),
    completedBy: uuid('completed_by'), // @APP_CHECKED - Request user when completing; null when not completed. Older completed rows may stay null
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledBy: uuid('cancelled_by'), // @APP_CHECKED - Request user when cancelled from a production plan; null when not cancelled, on contract-review cascade, or on older cancelled rows
    carriedOverAt: timestamp('carried_over_at', { withTimezone: true }),
    carriedOverBy: uuid('carried_over_by'), // @APP_CHECKED - Request user on carry-over; null when not carried over. Older carried-over rows may stay null
    notes: text('notes'),
  },
  (table) => [
    foreignKey({
      name: 'ppmi_batch_id_fk',
      columns: [table.batchId],
      foreignColumns: [productionPlanBatches.id],
    }),
    foreignKey({
      name: 'ppmi_batch_plan_fk',
      columns: [table.batchId, table.planId],
      foreignColumns: [productionPlanBatches.id, productionPlanBatches.planId],
    }),
    foreignKey({
      name: 'ppmi_contract_item_id_fk',
      columns: [table.contractItemId],
      foreignColumns: [contractItems.id],
    }),
    foreignKey({
      name: 'ppmi_completed_by_fk',
      columns: [table.completedBy],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: 'ppmi_cancelled_by_fk',
      columns: [table.cancelledBy],
      foreignColumns: [users.id],
    }),
    foreignKey({
      name: 'ppmi_carried_over_by_fk',
      columns: [table.carriedOverBy],
      foreignColumns: [users.id],
    }),
    index('ppmi_batch_id_idx').on(table.batchId),
    index('ppmi_plan_id_idx').on(table.planId),
    index('ppmi_contract_item_id_idx').on(table.contractItemId),
    index('ppmi_completed_at_idx').on(table.completedAt),
    index('ppmi_completed_by_idx').on(table.completedBy),
    index('ppmi_cancelled_at_idx').on(table.cancelledAt),
    index('ppmi_cancelled_by_idx').on(table.cancelledBy),
    index('ppmi_carried_over_at_idx').on(table.carriedOverAt),
    index('ppmi_carried_over_by_idx').on(table.carriedOverBy),
    unique('ppmi_batch_contract_item_unique').on(table.batchId, table.contractItemId),
    positiveQuantityCheck('ppmi_quantity_positive', table.quantity),
    nonNegativeNullableQuantityCheck('ppmi_completed_quantity_non_negative', table.completedQuantity),
    check(
      'ppmi_completed_quantity_lte_quantity',
      sql`${table.completedQuantity} IS NULL OR ${table.completedQuantity} <= ${table.quantity}`,
    ),
    check(
      'ppmi_terminal_exclusive',
      sql`(
        (${table.completedAt} IS NOT NULL)::int
        + (${table.cancelledAt} IS NOT NULL)::int
        + (${table.carriedOverAt} IS NOT NULL)::int
      ) <= 1`,
    ),
    check('ppmi_completed_qty_matches', sql`${table.completedAt} IS NULL OR ${table.completedQuantity} = ${table.quantity}`),
    check('ppmi_carried_over_qty_set', sql`${table.carriedOverAt} IS NULL OR ${table.completedQuantity} IS NOT NULL`),
    // Actor cannot exist without its timestamp. Timestamp without actor is allowed for older rows and contract-review cascade.
    check('ppmi_completed_by_requires_at', sql`${table.completedBy} IS NULL OR ${table.completedAt} IS NOT NULL`),
    check('ppmi_cancelled_by_requires_at', sql`${table.cancelledBy} IS NULL OR ${table.cancelledAt} IS NOT NULL`),
    check('ppmi_carried_over_by_requires_at', sql`${table.carriedOverBy} IS NULL OR ${table.carriedOverAt} IS NOT NULL`),
  ],
);

export const productionPlanItemNotes = pgTable(
  'production_plan_item_notes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    planItemId: uuid('plan_item_id').notNull(),
    note: text('note').notNull(),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
    createdAt,
  },
  (table) => [
    foreignKey({
      name: 'pp_item_notes_plan_item_id_fk',
      columns: [table.planItemId],
      foreignColumns: [productionPlanItems.id],
    }),
    index('production_plan_item_notes_plan_item_id_idx').on(table.planItemId),
    index('production_plan_item_notes_created_by_idx').on(table.createdBy),
  ],
);

// ============================== RELATIONS ==============================

export const productionPlansRelations = relations(productionPlans, ({ many }) => ({
  batches: many(productionPlanBatches),
}));

export const productionPlanBatchesRelations = relations(productionPlanBatches, ({ one, many }) => ({
  plan: one(productionPlans, {
    fields: [productionPlanBatches.planId],
    references: [productionPlans.id],
  }),
  contract: one(contracts, {
    fields: [productionPlanBatches.contractId],
    references: [contracts.id],
  }),
  cancelledBy: one(users, {
    fields: [productionPlanBatches.cancelledBy],
    references: [users.id],
    relationName: 'productionPlanBatchCancelledBy',
  }),
  createdBy: one(users, {
    fields: [productionPlanBatches.createdBy],
    references: [users.id],
    relationName: 'productionPlanBatchCreatedBy',
  }),
  carriedOverFromBatch: one(productionPlanBatches, {
    fields: [productionPlanBatches.carriedOverFromBatchId],
    references: [productionPlanBatches.id],
    relationName: 'ppbCarryOver',
  }),
  carriedOverToBatches: many(productionPlanBatches, {
    relationName: 'ppbCarryOver',
  }),
  items: many(productionPlanItems),
  materialItems: many(productionPlanMaterialItems),
}));

export const productionPlanItemsRelations = relations(productionPlanItems, ({ one, many }) => ({
  batch: one(productionPlanBatches, {
    fields: [productionPlanItems.batchId],
    references: [productionPlanBatches.id],
  }),
  plan: one(productionPlans, {
    fields: [productionPlanItems.planId],
    references: [productionPlans.id],
  }),
  productUnit: one(productUnits, {
    fields: [productionPlanItems.productUnitId],
    references: [productUnits.id],
  }),
  completedBy: one(users, {
    fields: [productionPlanItems.completedBy],
    references: [users.id],
    relationName: 'productionPlanItemCompletedBy',
  }),
  cancelledBy: one(users, {
    fields: [productionPlanItems.cancelledBy],
    references: [users.id],
    relationName: 'productionPlanItemCancelledBy',
  }),
  carriedOverBy: one(users, {
    fields: [productionPlanItems.carriedOverBy],
    references: [users.id],
    relationName: 'productionPlanItemCarriedOverBy',
  }),
  notes: many(productionPlanItemNotes),
  inventoryTransactions: many(inventoryTransactions),
}));

export const productionPlanMaterialItemsRelations = relations(productionPlanMaterialItems, ({ one }) => ({
  batch: one(productionPlanBatches, {
    fields: [productionPlanMaterialItems.batchId],
    references: [productionPlanBatches.id],
  }),
  plan: one(productionPlans, {
    fields: [productionPlanMaterialItems.planId],
    references: [productionPlans.id],
  }),
  contractItem: one(contractItems, {
    fields: [productionPlanMaterialItems.contractItemId],
    references: [contractItems.id],
  }),
  completedBy: one(users, {
    fields: [productionPlanMaterialItems.completedBy],
    references: [users.id],
    relationName: 'productionPlanMaterialItemCompletedBy',
  }),
  cancelledBy: one(users, {
    fields: [productionPlanMaterialItems.cancelledBy],
    references: [users.id],
    relationName: 'productionPlanMaterialItemCancelledBy',
  }),
  carriedOverBy: one(users, {
    fields: [productionPlanMaterialItems.carriedOverBy],
    references: [users.id],
    relationName: 'productionPlanMaterialItemCarriedOverBy',
  }),
}));

export const productionPlanItemNotesRelations = relations(productionPlanItemNotes, ({ one }) => ({
  planItem: one(productionPlanItems, {
    fields: [productionPlanItemNotes.planItemId],
    references: [productionPlanItems.id],
  }),
  createdBy: one(users, {
    fields: [productionPlanItemNotes.createdBy],
    references: [users.id],
  }),
}));
