import { relations } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, index, foreignKey, unique } from 'drizzle-orm/pg-core';
import { createdAt, materialUnitEnum, numeric, positiveQuantityCheck } from './common';
import { contracts } from './contracts';
import { customerReceptionItems, customerReceptionMaterialItems } from './customer-receptions';
import { users } from './users';

export const customerReturns = pgTable(
  'customer_returns',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').unique().notNull(), // Format: RET-00000001
    contractId: uuid('contract_id') // @APP_CHECKED - Every returned reception line must belong to this contract
      .notNull()
      .references(() => contracts.id),
    returnedAt: timestamp('returned_at', { withTimezone: true }).notNull(), // Date the customer returned the items
    notes: text('notes'),
    createdAt,
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    index('customer_returns_contract_id_idx').on(table.contractId),
    index('customer_returns_returned_at_idx').on(table.returnedAt),
    index('customer_returns_created_by_idx').on(table.createdBy),
  ],
);

export const customerReturnItems = pgTable(
  'customer_return_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerReturnId: uuid('customer_return_id').notNull(),
    customerReceptionItemId: uuid('customer_reception_item_id') // @APP_CHECKED - Parent handover line; unique so one reception line can be returned at most once
      .notNull()
      .unique(),
    notes: text('notes'),
  },
  (table) => [
    foreignKey({
      name: 'curi_return_id_fk',
      columns: [table.customerReturnId],
      foreignColumns: [customerReturns.id],
    }),
    foreignKey({
      name: 'curi_reception_item_id_fk',
      columns: [table.customerReceptionItemId],
      foreignColumns: [customerReceptionItems.id],
    }),
    index('curi_return_id_idx').on(table.customerReturnId),
  ],
);

// Material quantities returned against a parent reception material line. Quantity is in unit_of_measurement_selected.
export const customerReturnMaterialItems = pgTable(
  'customer_return_material_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerReturnId: uuid('customer_return_id').notNull(),
    customerReceptionMaterialItemId: uuid('customer_reception_material_item_id').notNull(), // @APP_CHECKED - Parent handover line on this return's contract; returnable qty is received minus already returned (base units)
    quantity: numeric('quantity').notNull(),
    unitOfMeasurementSelected: materialUnitEnum('unit_of_measurement_selected').notNull(), // @APP_CHECKED - Must be the material's base unit or one of its conversions
    notes: text('notes'),
  },
  (table) => [
    foreignKey({
      name: 'curmi_return_id_fk',
      columns: [table.customerReturnId],
      foreignColumns: [customerReturns.id],
    }),
    foreignKey({
      name: 'curmi_reception_mat_item_id_fk',
      columns: [table.customerReceptionMaterialItemId],
      foreignColumns: [customerReceptionMaterialItems.id],
    }),
    index('curmi_return_id_idx').on(table.customerReturnId),
    index('curmi_reception_mat_item_id_idx').on(table.customerReceptionMaterialItemId),
    unique('curmi_return_reception_item_unique').on(table.customerReturnId, table.customerReceptionMaterialItemId),
    positiveQuantityCheck('curmi_quantity_positive', table.quantity),
  ],
);

// ============================== RELATIONS ==============================

export const customerReturnsRelations = relations(customerReturns, ({ one, many }) => ({
  contract: one(contracts, {
    fields: [customerReturns.contractId],
    references: [contracts.id],
  }),
  createdBy: one(users, {
    fields: [customerReturns.createdBy],
    references: [users.id],
    relationName: 'customerReturnCreatedBy',
  }),
  items: many(customerReturnItems),
  materialItems: many(customerReturnMaterialItems),
}));

export const customerReturnItemsRelations = relations(customerReturnItems, ({ one }) => ({
  customerReturn: one(customerReturns, {
    fields: [customerReturnItems.customerReturnId],
    references: [customerReturns.id],
  }),
  customerReceptionItem: one(customerReceptionItems, {
    fields: [customerReturnItems.customerReceptionItemId],
    references: [customerReceptionItems.id],
  }),
}));

export const customerReturnMaterialItemsRelations = relations(customerReturnMaterialItems, ({ one }) => ({
  customerReturn: one(customerReturns, {
    fields: [customerReturnMaterialItems.customerReturnId],
    references: [customerReturns.id],
  }),
  customerReceptionMaterialItem: one(customerReceptionMaterialItems, {
    fields: [customerReturnMaterialItems.customerReceptionMaterialItemId],
    references: [customerReceptionMaterialItems.id],
  }),
}));
