# Database duplications

Columns that duplicate data reachable elsewhere. Default is DRY — add only when the benefit outweighs sync cost.

| Marker                          | Purpose                                                                                                      |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `@RFP_APP_CHECKED`              | Redundant for performance — copy on insert for list/filter without hot joins; validated in service           |
| `@COMPOSITE_FK_INTEGRITY_COPY`  | Integrity copy on the child row so a composite FK can reject a mismatch with the parent                      |
| `@CACHING_APP_SYNCED`           | Live cache — app recomputes from child rows or events                                                        |
| `@HISTORICAL_SNAPSHOT`          | Point-in-time value — frozen on insert (price/cost/assignment); master data may change later                 |

Schema format: `// @MARKER - brief rule`.

Sync/validation rules → `[application-logic.md](./application-logic.md)`.

---

## @RFP_APP_CHECKED

| Column                           | Canonical source                                                                                                 | Why                                                                                     |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `contracts.customer_id`          | `inquiries.customer_id` via `inquiry_id` when set; entered directly when `inquiry_id` is null                    | Filter contract reviews by customer without joining inquiries                           |
| `maintenance_orders.customer_id` | `customer_addresses.customer_id` via `customer_address_id`; or service agreement address when `service_contract` | Filter MOs by customer without deep joins                                               |
| `inquiry_items.product_code`     | `product_dimensions.product_code` via `product_dimension_id` when `item_type = product` (null on material lines) | Filter product lines by product without joining dimensions                              |
| `offer_items.product_code`       | Same                                                                                                             | Same                                                                                    |
| `preview_items.product_code`     | Same (preview stays product-only)                                                                                | Same                                                                                    |
| `contract_items.product_code`    | Same as inquiry/offer                                                                                            | Same                                                                                    |
| `supplier_invoices.supplier_id`  | Linked order's `supplier_id` (`material_purchase_orders`, `product_purchase_orders`, or `outsourcing_orders`)    | Unique (supplier, invoice number) and supplier filters without joining the parent order |

**Sync:** copy from canonical source on INSERT; immutable unless the driving FK changes (re-validate in service). Exception: `contracts.customer_id` is entered directly when `inquiry_id` is null.

---

## @COMPOSITE_FK_INTEGRITY_COPY

Not performance caches. The writer sets them from the parent row on insert. Composite foreign keys reject a mismatch, so the copy cannot drift.

| Column                                              | Must equal                                                                                                                    |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `supplier_quotation_items.request_for_quotation_id` | `supplier_quotations.request_for_quotation_id` and `request_for_quotation_items.request_for_quotation_id`                     |
| `supplier_quotation_items.material_code`            | `request_for_quotation_items.material_code` for `request_for_quotation_item_id`. MPO lines reuse it in `mpoi_sqi_material_fk` |
| `production_plan_items.plan_id`                     | `production_plan_batches.plan_id` for `batch_id`                                                                              |
| `production_plan_material_items.plan_id`            | `production_plan_batches.plan_id` for `batch_id`                                                                              |

---

## @CACHING_APP_SYNCED

| Column                                  | Source                                                                                                                                                                                                                           |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `offers.total_amount`                   | `SUM(quantity × unit_price)` from `offer_items` (product and material lines)                                                                                                                                                     |
| `contracts.total_amount`                | `SUM(quantity × unit_price)` from `contract_items` where `cancelled_at IS NULL` (product and material lines); null when any active line has no `unit_price`. **Temporary** legacy paper-backfill only — not the ERP-native model |
| `material_purchase_orders.total_amount` | `SUM(quantity_ordered × unit_price)` from `material_purchase_order_items`                                                                                                                                                        |
| `product_purchase_orders.total_amount`  | `SUM(quantity_ordered × unit_price)` from `product_purchase_order_items`                                                                                                                                                         |
| `outsourcing_orders.total_amount`       | `SUM(quantity_ordered × unit_manufacturing_cost)` from `outsourcing_order_items`                                                                                                                                                 |
| `materials.quantity`                    | Net from `inventory_transaction_items` by `transaction_type` (receipt +, issue −, return +). **Not yet applied** when creating material-purchase receipt IVTs (issue flow unfinished).                                           |
| `materials.unit_price`                  | Derived from `inventory_transaction_items.unit_price` per costing method. **Not yet applied** on material-purchase receipt IVT create (same reason).                                                                             |
| `material_purchase_orders.completed_at` | All lines fully received (`received + rejected = ordered`) across receipts                                                                                                                                                       |
| `product_purchase_orders.completed_at`  | Every ordered unit has a `product_purchase_receipt_items` row                                                                                                                                                                    |
| `outsourcing_orders.completed_at`       | All lines fully received (`received + rejected = ordered`) across receipts                                                                                                                                                       |
| `product_units.received_at`             | Parent `product_purchase_receipts.received_at` via receipt item                                                                                                                                                                  |
| `product_units.delivered_at`            | Parent `deliveries.completed_at` via the open `delivery_items` row; cleared on customer return                                                                                                                                   |
| `product_units.installed_at`            | Parent `installations.completed_at` via the open `installation_items` row; cleared on customer return                                                                                                                            |
| `product_units.customer_received_at`    | Parent `customer_receptions.received_at` via the open `customer_reception_items` row (no matching `customer_return_items`); cleared on customer return                                                                            |
| `product_units.cancelled_at`            | Unit dropped on quantity decrease, native line cancel/replace, or a contract review cancel that requests unit cancel. Parent-line cancel alone does not set it                                                                   |

**Concurrency:** use `sql\`quantity + ${n}`for`materials.quantity` — never read-modify-write in Node.

---

## @HISTORICAL_SNAPSHOT

| Column                                                                | Set on insert from                                                                                                                                     |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `offer_items.unit_price`                                              | Quoted price (e.g. catalog BOM × `pricing_factor`)                                                                                                     |
| `contract_items.unit_price`                                           | Pre-discount quoted price; changes via cancel-and-replace only. **Temporary:** nullable on legacy lines for paper backfill; required on ERP-native     |
| `inventory_transaction_items.unit_price`                              | User-provided actual price at transaction time. Exception: posted MPO line correction rewrites it via `convertUnitPrice` from the corrected order line |
| `maintenance_order_materials.unit_price`                              | Selling price at time of use                                                                                                                           |
| `material_purchase_requisitions.production_sub_department_manager_id` | `production_sub_department_managers.manager_id` for the requisition's `production_sub_department`; null when `for_stock` is true                       |
| `audit_logs.actor_name`                                               | `users.name` for `actor_user_id` at change time                                                                                                        |
| `audit_logs.actor_is_admin`                                           | `users.is_admin` for `actor_user_id` at change time                                                                                                    |
| `audit_logs.actor_role_id`                                            | `users.role_id` for `actor_user_id` at change time                                                                                                     |
| `audit_logs.actor_department_id`                                      | `users.department_id` for `actor_user_id` at change time                                                                                               |
| `audit_logs.parent_table_name` / `parent_record_id`                   | Immediate FK parent identity at change time                                                                                                            |
| `audit_logs.root_table_name` / `root_record_id`                       | Owning business-document identity at change time (null on reference data)                                                                              |

**Rules:** set once on INSERT; omit from update DTOs. Re-copy only when the driving FK changes (e.g. production department on an editable requisition). Clear to null when switching an editable requisition to `for_stock`; re-copy when switching from stock to a department. Not the same as live master data (`materials.unit_price`, current `production_sub_department_managers`).

`audit_logs` rows are never updated — actor and parent/root snapshots are frozen on insert only.

---

## When to add

1. **RFP** — column reachable via FK chain but queried/filtered often; join cost > storage + sync.
2. **Caching** — aggregate or status mirror recomputed from children/events.
3. **Snapshot** — business value must stay fixed while master data changes.

Add the marker on the column and document it here.
