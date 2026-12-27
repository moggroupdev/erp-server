import { relations } from 'drizzle-orm';
import { pgTable, uuid, text, timestamp, index, foreignKey } from 'drizzle-orm/pg-core';
import { createdAt } from './common';
import { users } from './users';
import { contractItems } from './contracts';
import { productionPlanItems } from './production-plans';
import { deliveryItems } from './deliveries';
import { installationItems } from './installations';
import { customerReceptionItems } from './customer-receptions';
import { productPurchaseReceiptItems } from './purchasing-products';
import { maintenanceOrderItems } from './maintenance-orders';

export const productUnits = pgTable(
  'product_units',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    serialNumber: text('serial_number').notNull().unique(),
    supplierSerialNumber: text('supplier_serial_number').unique(), // For the imported products
    contractItemId: uuid('contract_item_id').notNull(), // @APP_CHECKED - Must be a product line
    productionFinishedAt: timestamp('production_finished_at', { withTimezone: true }), // Set when the last open department plan item for the unit is completed; legacy contract review create/update may also set it
    // @CACHING_APP_SYNCED - Unit lifecycle timestamps derived from workflow child tables
    receivedAt: timestamp('received_at', { withTimezone: true }), // @CACHING_APP_SYNCED - Derived from product_purchase_receipt_items when parent receipt received_at is set
    deliveredAt: timestamp('delivered_at', { withTimezone: true }), // @CACHING_APP_SYNCED - Derived from deliveries.completed_at via delivery_items
    installedAt: timestamp('installed_at', { withTimezone: true }), // @CACHING_APP_SYNCED - Derived from installations.completed_at via installation_items
    customerReceivedAt: timestamp('customer_received_at', { withTimezone: true }), // @CACHING_APP_SYNCED - Derived from the open customer_receptions.received_at via customer_reception_items; cleared on customer return
    warrantyStartedAt: timestamp('warranty_started_at', { withTimezone: true }), // Warranty start; independent of customer receptions
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }), // @CACHING_APP_SYNCED - Set when the unit is dropped on quantity decrease, on native line cancel/replace, or when a contract review cancel requests unit cancel; not implied by parent-line cancel alone
    notes: text('notes'),
    createdAt,
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id),
  },
  (table) => [
    foreignKey({
      name: 'pu_contract_item_id_fk',
      columns: [table.contractItemId],
      foreignColumns: [contractItems.id],
    }),
    index('product_units_contract_item_id_idx').on(table.contractItemId),
    index('product_units_created_at_idx').on(table.createdAt),
    index('product_units_production_finished_at_idx').on(table.productionFinishedAt),
    index('product_units_received_at_idx').on(table.receivedAt),
    index('product_units_delivered_at_idx').on(table.deliveredAt),
    index('product_units_installed_at_idx').on(table.installedAt),
    index('product_units_customer_received_at_idx').on(table.customerReceivedAt),
    index('product_units_warranty_started_at_idx').on(table.warrantyStartedAt),
    index('product_units_cancelled_at_idx').on(table.cancelledAt),
  ],
);

// ============================== RELATIONS ==============================

export const productUnitsRelations = relations(productUnits, ({ one, many }) => ({
  contractItem: one(contractItems, {
    fields: [productUnits.contractItemId],
    references: [contractItems.id],
  }),
  productionPlanItems: many(productionPlanItems),
  deliveryItems: many(deliveryItems),
  installationItems: many(installationItems),
  customerReceptionItems: many(customerReceptionItems),
  purchaseReceiptItem: one(productPurchaseReceiptItems, {
    fields: [productUnits.id],
    references: [productPurchaseReceiptItems.productUnitId],
  }),
  maintenanceOrderItems: many(maintenanceOrderItems),
  createdBy: one(users, {
    fields: [productUnits.createdBy],
    references: [users.id],
  }),
}));
