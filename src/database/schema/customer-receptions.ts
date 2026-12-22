import { relations, sql } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, index, foreignKey, unique, check } from 'drizzle-orm/pg-core';
import { createdAt, materialUnitEnum, numeric, positiveQuantityCheck } from './common';
import { contracts, contractItems } from './contracts';
import { customerReturnItems, customerReturnMaterialItems } from './customer-returns';
import { deliveries } from './deliveries';
import { installations } from './installations';
import { productUnits } from './product-units';
import { users } from './users';

export const customerReceptions = pgTable(
  'customer_receptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    code: text('code').unique().notNull(), // Format: REC-00000001
    legacyNumber: text('legacy_number').unique(), // @APP_CHECKED - Paper reception number (free text, trimmed); null on ERP-native receptions
    contractId: uuid('contract_id') // @APP_CHECKED - Every product unit and material line must belong to this contract
      .notNull()
      .references(() => contracts.id),
    deliveryId: uuid('delivery_id') // @APP_CHECKED - When set, all items must belong to this delivery
      .references(() => deliveries.id),
    installationId: uuid('installation_id') // @APP_CHECKED - When set, all items must belong to this installation
      .references(() => installations.id),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(), // Date the customer received the items
    notes: text('notes'),
    createdAt,
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    index('customer_receptions_contract_id_idx').on(table.contractId),
    index('customer_receptions_delivery_id_idx').on(table.deliveryId),
    index('customer_receptions_installation_id_idx').on(table.installationId),
    index('customer_receptions_received_at_idx').on(table.receivedAt),
    index('customer_receptions_created_by_idx').on(table.createdBy),
    check(
      'customer_receptions_legacy_number_nonblank',
      sql`${table.legacyNumber} IS NULL OR length(btrim(${table.legacyNumber})) > 0`,
    ),
  ],
);

export const customerReceptionItems = pgTable(
  'customer_reception_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerReceptionId: uuid('customer_reception_id')
      .notNull()
      .references(() => customerReceptions.id),
    productUnitId: uuid('product_unit_id') // @APP_CHECKED - At most one open handover: a unit may appear on a later reception only after the previous reception line is returned
      .notNull()
      .references(() => productUnits.id),
    notes: text('notes'),
  },
  (table) => [
    index('customer_reception_items_reception_id_idx').on(table.customerReceptionId),
    index('customer_reception_items_product_unit_id_idx').on(table.productUnitId),
  ],
);

// Material quantities acknowledged on a customer reception. Quantity is in unit_of_measurement_selected on this row.
export const customerReceptionMaterialItems = pgTable(
  'customer_reception_material_items',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    customerReceptionId: uuid('customer_reception_id').notNull(),
    contractItemId: uuid('contract_item_id').notNull(), // @APP_CHECKED - Must be a material line; when parent has delivery_id, must be on that delivery; cumulative qty capped by delivered (with delivery) or net issued (without), in base units
    quantity: numeric('quantity').notNull(),
    unitOfMeasurementSelected: materialUnitEnum('unit_of_measurement_selected').notNull(), // @APP_CHECKED - Must be the material's base unit or one of its conversions
    notes: text('notes'),
  },
  (table) => [
    foreignKey({
      name: 'crmi_reception_id_fk',
      columns: [table.customerReceptionId],
      foreignColumns: [customerReceptions.id],
    }),
    foreignKey({
      name: 'crmi_contract_item_id_fk',
      columns: [table.contractItemId],
      foreignColumns: [contractItems.id],
    }),
    index('crmi_reception_id_idx').on(table.customerReceptionId),
    index('crmi_contract_item_id_idx').on(table.contractItemId),
    unique('crmi_reception_contract_item_unique').on(table.customerReceptionId, table.contractItemId),
    positiveQuantityCheck('crmi_quantity_positive', table.quantity),
  ],
);

// ============================== RELATIONS ==============================

export const customerReceptionsRelations = relations(customerReceptions, ({ one, many }) => ({
  contract: one(contracts, {
    fields: [customerReceptions.contractId],
    references: [contracts.id],
  }),
  delivery: one(deliveries, {
    fields: [customerReceptions.deliveryId],
    references: [deliveries.id],
  }),
  installation: one(installations, {
    fields: [customerReceptions.installationId],
    references: [installations.id],
  }),
  createdBy: one(users, {
    fields: [customerReceptions.createdBy],
    references: [users.id],
    relationName: 'customerReceptionCreatedBy',
  }),
  items: many(customerReceptionItems),
  materialItems: many(customerReceptionMaterialItems),
}));

export const customerReceptionItemsRelations = relations(customerReceptionItems, ({ one }) => ({
  customerReception: one(customerReceptions, {
    fields: [customerReceptionItems.customerReceptionId],
    references: [customerReceptions.id],
  }),
  productUnit: one(productUnits, {
    fields: [customerReceptionItems.productUnitId],
    references: [productUnits.id],
  }),
  customerReturnItem: one(customerReturnItems, {
    fields: [customerReceptionItems.id],
    references: [customerReturnItems.customerReceptionItemId],
  }),
}));

export const customerReceptionMaterialItemsRelations = relations(customerReceptionMaterialItems, ({ one, many }) => ({
  customerReception: one(customerReceptions, {
    fields: [customerReceptionMaterialItems.customerReceptionId],
    references: [customerReceptions.id],
  }),
  contractItem: one(contractItems, {
    fields: [customerReceptionMaterialItems.contractItemId],
    references: [contractItems.id],
  }),
  customerReturnMaterialItems: many(customerReturnMaterialItems),
}));
