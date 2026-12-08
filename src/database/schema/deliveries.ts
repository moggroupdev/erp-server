import { relations, sql } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, index, check, foreignKey, unique } from 'drizzle-orm/pg-core';
import { createdAt, lineItemTypeEnum, numeric, positiveQuantityCheck } from './common';
import { contracts, contractItems } from './contracts';
import { customerReceptions } from './customer-receptions';
import { productUnits } from './product-units';
import { trips } from './trips';
import { users } from './users';
import { LINE_ITEM_TYPES } from 'src/utils/constants';

export const deliveries = pgTable(
  'deliveries',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').unique().notNull(), // Format: DEL-00000001
    contractId: uuid('contract_id') // Address is derived from contract.delivery_address_id
      .notNull()
      .references(() => contracts.id),
    tripId: uuid('trip_id').references(() => trips.id),
    // Status can be deduced from these dates
    scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    assignedTo: uuid('assigned_to').references(() => users.id),
    notes: text('notes'),
    createdAt,
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    index('deliveries_contract_id_idx').on(table.contractId),
    index('deliveries_trip_id_idx').on(table.tripId),
    index('deliveries_scheduled_at_idx').on(table.scheduledAt),
    index('deliveries_completed_at_idx').on(table.completedAt),
    index('deliveries_cancelled_at_idx').on(table.cancelledAt),
    index('deliveries_assigned_to_idx').on(table.assignedTo),
    index('deliveries_created_by_idx').on(table.createdBy),
    check('deliveries_completed_cancelled_exclusive', sql`${table.completedAt} IS NULL OR ${table.cancelledAt} IS NULL`),
    check(
      'deliveries_completed_at_gte_scheduled_at',
      sql`${table.completedAt} IS NULL OR ${table.scheduledAt} IS NULL OR ${table.completedAt} >= ${table.scheduledAt}`,
    ),
    check(
      'deliveries_cancelled_at_gte_scheduled_at',
      sql`${table.cancelledAt} IS NULL OR ${table.scheduledAt} IS NULL OR ${table.cancelledAt} >= ${table.scheduledAt}`,
    ),
  ],
);

export const deliveryItems = pgTable(
  'delivery_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    deliveryId: uuid('delivery_id')
      .notNull()
      .references(() => deliveries.id),
    productUnitId: uuid('product_unit_id') // @APP_CHECKED - Must belong to parent delivery's contract_id
      .notNull()
      .unique()
      .references(() => productUnits.id),
    notes: text('notes'),
  },
  (table) => [index('delivery_items_delivery_id_idx').on(table.deliveryId)],
);

// Material quantities shipped on a delivery. Quantity is in the contract line's unit_of_measurement_selected.
export const deliveryMaterialItems = pgTable(
  'delivery_material_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    deliveryId: uuid('delivery_id').notNull(),
    contractItemId: uuid('contract_item_id').notNull(), // @APP_CHECKED - Must belong to parent delivery's contract_id; cumulative qty across non-cancelled deliveries capped by net issued
    // Discriminator for composite FK to contract_items(id, item_type); always 'material'
    contractItemType: lineItemTypeEnum('contract_item_type').notNull().default(LINE_ITEM_TYPES.MATERIAL),
    quantity: numeric('quantity').notNull(),
    notes: text('notes'),
  },
  (table) => [
    foreignKey({
      name: 'dmi_delivery_id_fk',
      columns: [table.deliveryId],
      foreignColumns: [deliveries.id],
    }),
    foreignKey({
      name: 'dmi_contract_item_fk',
      columns: [table.contractItemId, table.contractItemType],
      foreignColumns: [contractItems.id, contractItems.itemType],
    }),
    index('dmi_delivery_id_idx').on(table.deliveryId),
    index('dmi_contract_item_id_idx').on(table.contractItemId),
    unique('dmi_delivery_contract_item_unique').on(table.deliveryId, table.contractItemId),
    check('dmi_contract_item_type_material', sql`${table.contractItemType} = 'material'`),
    positiveQuantityCheck('dmi_quantity_positive', table.quantity),
  ],
);

// ============================== RELATIONS ==============================

export const deliveriesRelations = relations(deliveries, ({ one, many }) => ({
  contract: one(contracts, {
    fields: [deliveries.contractId],
    references: [contracts.id],
  }),
  trip: one(trips, {
    fields: [deliveries.tripId],
    references: [trips.id],
  }),
  createdBy: one(users, {
    fields: [deliveries.createdBy],
    references: [users.id],
    relationName: 'deliveryCreatedBy',
  }),
  assignedTo: one(users, {
    fields: [deliveries.assignedTo],
    references: [users.id],
    relationName: 'deliveryAssignedTo',
  }),
  items: many(deliveryItems),
  materialItems: many(deliveryMaterialItems),
  customerReceptions: many(customerReceptions),
}));

export const deliveryItemsRelations = relations(deliveryItems, ({ one }) => ({
  delivery: one(deliveries, {
    fields: [deliveryItems.deliveryId],
    references: [deliveries.id],
  }),
  productUnit: one(productUnits, {
    fields: [deliveryItems.productUnitId],
    references: [productUnits.id],
  }),
}));

export const deliveryMaterialItemsRelations = relations(deliveryMaterialItems, ({ one }) => ({
  delivery: one(deliveries, {
    fields: [deliveryMaterialItems.deliveryId],
    references: [deliveries.id],
  }),
  contractItem: one(contractItems, {
    fields: [deliveryMaterialItems.contractItemId],
    references: [contractItems.id],
  }),
}));
