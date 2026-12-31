# Application logic

Business rules **not** enforced by DB triggers — implement in NestJS services.

| Marker                | Meaning                                                                      |
| --------------------- | ---------------------------------------------------------------------------- |
| `@RFP_APP_CHECKED`    | App **copies** on insert from canonical source and **validates** consistency |
| `@CACHING_APP_SYNCED` | App **writes** this column from other tables or events                       |
| `@APP_CHECKED`        | App **validates** on create/update (cross-table, conditional requiredness)   |

Duplication Inventory → `[db-duplications.md](./db-duplications.md)`.

---

## Global policies

- **No hard deletion** — use `deleted_at`, `blacklisted_at`, `cancelled_at`, or status; history stays queryable.
- **Codes immutable** — auto-generated `code` columns (triggers) omitted from create/update DTOs.
- **Snapshots immutable** — `@HISTORICAL_SNAPSHOT` columns set on insert only; omit from update DTOs.
- **Audit log immutable** — `audit_logs` is append-only: never update or delete rows (not soft-deleted either). Soft-delete / cancel / blacklist / approval on other tables are recorded as `action = 'update'` with before/after snapshots.

---

## Audit trail

Hybrid writer: Nest sets request/actor context (`erp.*` GUCs); Postgres `audit_emit` trigger inserts `audit_logs`. Domain services do **not** call an audit API.

Full design, GUC bridge, file map, query patterns, and ops → **[audit-trail.md](./audit-trail.md)**.

Policies: `audit_logs` append-only; do not audit `audit_logs` or `login_history`; redact `users.password` in snapshots; soft lifecycle fields are updates, not deletes.

Maintenance rule: new or changed services/controllers normally need **no** audit-specific code as long as writes still use the wrapped Drizzle pool. New tables require re-running `db:triggers`; only update `triggers.sql` when a table must be excluded from auditing or when a new child table needs `parent_*` / `root_*` linkage in `audit_resolve_linkage`.

---

## @RFP_APP_CHECKED

Set from canonical source on INSERT; immutable unless driving FK changes.

| Column                                                  | Rule                                                                                                                                                                  |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `contracts.customer_id`                                 | Copy `inquiries.customer_id` when `inquiry_id` is set; entered directly when `inquiry_id` is null. When `delivery_address_id` is set, it must belong to that customer |
| `maintenance_orders.customer_id`                        | From `customer_address_id` or service agreement address when `service_contract`                                                                                       |
| `*_items.product_code` (inquiry/offer/preview/contract) | Copy `product_dimensions.product_code` for `product_dimension_id` when `item_type = product`; null on material lines (preview stays product-only)                     |
| `supplier_invoices.supplier_id`                         | Copy from linked order's `supplier_id` (`material_purchase_orders`, `product_purchase_orders`, or `outsourcing_orders`); must match parent                            |

On contract review creation: when `offer_id` is set, copy `offers.discount_pct` to `contracts.discount_pct` (`@APP_CHECKED`, not snapshot).

---

## @CACHING_APP_SYNCED

Recalculate inside a transaction when source rows change.

**Parent totals** — default to `0` when no lines remain:

| Column                                  | Formula                                                                                                                                                                 |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `offers.total_amount`                   | `SUM(quantity × unit_price)`                                                                                                                                            |
| `contracts.total_amount`                | `SUM(quantity × unit_price)` where `cancelled_at IS NULL`; null when any active line has no `unit_price` (temporary; legacy paper backfill only — see Contract reviews) |
| `material_purchase_orders.total_amount` | `SUM(quantity_ordered × unit_price)`                                                                                                                                    |
| `product_purchase_orders.total_amount`  | `SUM(quantity_ordered × unit_price)`                                                                                                                                    |
| `outsourcing_orders.total_amount`       | `SUM(quantity_ordered × unit_manufacturing_cost)`                                                                                                                       |

`**materials.quantity`\*\* — on inventory item insert/delete/update: receipt +, issue −, return +; revert on delete; use `sql\`quantity + ${n}`. Omit from material create/update DTOs (schema default `0` on create).

**Important (deferred):** Creating a material-purchase-linked `inventory_transactions` row of type `receipt` does **not** yet sync `materials.quantity` or `materials.unit_price`. Issue posting is not implemented; applying a one-sided receipt delta would leave stock wrong once issues exist. Leave the document rows in place and wire stock/costing sync when issue flows land. The same obligation applies to posted MPO line correction (`PATCH /material-purchase-orders/:orderId/items/:itemId`): it rewrites the inventory line quantity and unit price but must later apply those changes as a stock/costing delta when sync lands.

`**materials.unit_price`\*\* — recalculate from `inventory_transaction_items.unit_price` when inventory items change; apply configured costing method; omit from material create/update DTOs (schema default `0`). The average-price-gaps report audits this not-yet-synced cache against the quantity-weighted average of non-cancelled `material_purchase_order_items` (converted to the material's base unit).

`**materials.opening_unit_price` / `materials.opening_quantity`\*\* — omit from material create/update DTOs (schema defaults `0`); not client-writable via materials CRUD.

**PO `completed_at`** — set when fully fulfilled (`received + rejected = ordered` in base units across all receipts); clear if receipts reversed. Create-receipt currently sets `completed_at` when fully covered; reverse is out of scope. Posted line correction leaves `completed_at` unchanged unless `updateCompletedAt` is true.

**`outsourcing_orders.completed_at`** — set when all order lines are fully received (`received + rejected = ordered`) across receipts; clear if receipts reversed.

**`product_units` timestamps** — `received_at`, `delivered_at`, `installed_at`, `customer_received_at`, and `cancelled_at` mirror workflow events; update or clear when source is undone (e.g. delivery cancelled, customer return). `production_finished_at` is set when completing a plan unit item leaves that unit with no remaining open plan items on any department. Legacy contract review create/update may also set it. Production plans do not clear this timestamp. `cancelled_at` is set when a unit is dropped on quantity decrease, on native line cancel/replace, or when a contract review cancel requests unit cancel; cancelling a parent line or the contract review does not set it by itself. `warranty_started_at` is not derived from receptions (no workflow writes it yet); warranty end = `warranty_started_at` + 1 year (API only). A customer return clears `customer_received_at`, `delivered_at`, and `installed_at` so the same serial can be delivered, installed, and received again.

**Serial numbers** — auto-generate on unit creation; unique; omit from update DTOs. Legacy contract review create accepts a client-supplied 12-digit serial instead, plus a supplier serial when the product is imported. Legacy update must not change serial or supplier serial on a kept unit.

---

## @APP_CHECKED — validations

Skip when DB already enforces (checks, partial unique indexes, deferred triggers).

### Customers and suppliers (blacklist)

`blacklisted_at` and `added_to_blacklist_by` are a pair (DB check). Set both together on blacklist; clear both on remove. No reason column.

- List excludes blacklisted rows unless `blacklisted=true` (exact value). Pickers and the suppliers print list stay on the active set.
- `GET /customers/:id` and `GET /suppliers/:id` still return a blacklisted record.
- While blacklisted: reject header update, address writes (add / set default), contact-person writes (add / set primary), and advance-payment certificate writes (add / update / delete). Reads stay allowed.
- Existing contracts, orders, and invoices stay as they are. Creating a new document with an already-known id is not extra-blocked.
- `PUT /customers/:id/blacklist` and `DELETE /customers/:id/blacklist` (same for suppliers). Permission: `update_customer` / `update_supplier`.

### Customers (merge duplicates)

- Merge duplicates via `GET /customers/:id/merge-preview?removeId=…` and `POST /customers/:id/merge` (`merge_customers`). The URL `:id` is the kept customer; `removeId` is merged into it then hard-deleted. Body requires `confirmationCode` matching the removed customer's `code`.
- Guards (returned as preview blockers; merge re-checks inside a transaction and 409s if any remain): different ids; both exist; unique identity fields (`phone`, `email`, `tax_number`, `commercial_registration_number`) abort when both sides are non-null and differ; app-rule collisions abort when a related document would still disagree on customer after treating keep/remove as one (contract vs inquiry, contract vs delivery address, maintenance order vs address).
- Writes (audited): clear removed-side default address / primary contact flags when the kept side already has them; null unique fields on removed that will fill kept; repoint every customer FK from remove → keep (addresses, contact persons, inquiries, contracts, maintenance orders, legacy issue permits — address-linked service agreements / delivery / maintenance rows move with the address, no separate `customer_id` rewrite; customer receptions follow the contract, no direct customer FK); fill empty kept profile fields from removed (`phone`, `email`, tax/CR numbers, `classification`, `website`, `notes`); copy blacklist pair when only removed is blacklisted; name stays on kept; hard-delete the removed `customers` row; abort if any reference to remove remains.
- **Maintenance:** merge reference lists are hardcoded in `CustomerMergeService` (not discovered from Postgres); update that service in the same change (see AGENTS.md → Customer merge service).

### Inventory (`inventory_transactions` / `inventory_transaction_items`)

All sources live on the header — one source event per transaction; items only carry material, selected unit, quantity, and price. Source exclusivity and source-vs-`transaction_type` matching are DB checks (`inv_tx_source_non_conflicting`, `inv_tx_receipt_source_type_match`, `inv_tx_issue_source_type_match`, `inv_tx_contract_source_type_match`), so unscoped `return` transactions can carry no source at all.

- A production issue is scoped to one `production_plan_item_id` (one unit on one department plan) per transaction
- Contract-sourced stock movements use `contract_id` with `transaction_type` in (`issue`, `return`) only (`inv_tx_contract_source_type_match`)
- Each item's `material_code` must belong to the header source (e.g. a line of the linked purchase receipt, a `maintenance_order_materials` row of the linked maintenance order, the plan item's product BOM, or an active material line on the linked contract)
- `unit_of_measurement_selected` (`@APP_CHECKED`): required; must be the material's base `unit_of_measurement` or one of its `material_unit_conversions`; `quantity` / `unit_price` are in this unit. Syncing into `materials.quantity` (always base-unit) requires converting each line to the material's base unit
- Material purchase receipt → inventory receipt (`transaction_type = 'receipt'`, `material_purchase_receipt_id` set):
  - Via `POST /inventory-transactions/from-material-purchase-receipt/:receiptId` with permission `add_inventory_transaction`
  - Body requires `legacyNumber` (رقم الإذن); column stays nullable in DB for migrated rows
  - App enforces at most one IVT per receipt for new posts (legacy rows may already have several)
  - Items are projected from receipt lines with `quantity_received > 0`; `unit_price` is copied from the MPO line and converted into the receipt line's unit (not client-writable)
  - Does **not** update `materials.quantity` / `materials.unit_price` yet (see deferred note under Caching)
  - Posted MPO line correction may rewrite that inventory item's `material_code`, selected unit, quantity, and converted `unit_price` (see Purchasing → posted line correction)
- Contract issue / return (schema ready; create endpoints not built yet):
  - Contract must be open (not cancelled or completed)
  - Issued material must have an active (`cancelled_at IS NULL`) material line on that contract
  - Net issued per `(contract_id, material_code)` in base units = sum(issue) − sum(return); cannot exceed the active line's ordered quantity converted to base; a return cannot take net issued below the quantity already on non-cancelled `delivery_material_items` or **net** customer-received quantity (`customer_reception_material_items` minus `customer_return_material_items`, also converted to base)
  - Stock/costing sync into `materials.quantity` / `materials.unit_price` stays deferred (same as receipt sync)

### Warehouse (legacy issue permits)

- `legacy_issue_permit_items.sequence_order` — sequential display order within a permit; assigned from create-payload array order (`index + 1`), `max + 1` when appending an item, or `index + 1` from a full item-id list on reorder
- `legacy_issue_permit_items` — hard-delete of a line is allowed (including the last remaining item); empty permits are valid
- `legacy_issue_permit_items.material_code` — optional; empty items are allowed. When set, `unit_of_measurement_selected` and `quantity` are required (create, add, and update)
- `GET /legacy-issue-permits/items-with-notes` — returns every line whose `notes` is non-null and not blank after trim (including note-only lines with no material); optional filters: permit `date` range (`from`/`to` as inclusive calendar days), `permitType`, `productionSubDepartment`, `isSst`, `isCancelled`, `customerId`, `creatorId`; ordered by permit date desc, permit number desc, then `sequence_order`
- `GET /legacy-issue-permits/with-empty-items` — returns distinct permits that have at least one line with `material_code IS NULL`, with `emptyItemCount` and optional customer; same optional filters as `items-with-notes`; ordered by permit date desc, permit number desc; permits with zero child rows are not included
- `legacy_issue_permits.issue_order_number` / `issue_order_date` — optional as a pair; both null or both set (DB check + service)
- `legacy_issue_permits.permit_type` — required. Field rules by type (DB checks + service):
  - `contract_review`: optional `contract_number`; optional `customer_id` **or** `has_multiple_customers`; no maintenance fields
  - `maintenance_order`: optional `maintenance_order_number` / `maintenance_order_type`; optional `customer_id` **or** `has_multiple_customers`; no `contract_number`
  - `production_department`: `production_sub_department` required; no contract, maintenance, or customer fields
  - `internal_use` / `executive_personal`: no contract, maintenance, or customer fields
- When `has_multiple_customers` is true: `customer_id`, `contract_number`, and `maintenance_order_number` must all be null
- `legacy_issue_permits.customer_id` — optional FK to `customers`; verified to exist when set. Hard-delete of a referenced customer is blocked by the FK
- `legacy_issue_permits.is_sst` — boolean (default false). SST and normal permits share the table; uniqueness of `issue_permit_number` is split by two partial unique indexes (`lip_number_normal_uidx` where `is_sst = false`, `lip_number_sst_uidx` where `is_sst = true`), so the same paper number may exist once in each group
- `legacy_issue_permits.is_cancelled` — boolean (default false). Create/update header DTOs omit it; toggled only via dedicated endpoints. Cancelled permits remain editable (header + items) under `update_legacy_issue_permit`
- `legacy_issue_permits.cancellation_reason` (`@APP_CHECKED`) — required (trimmed non-empty) when cancelling; null when not cancelled. DB check: `(is_cancelled = true) = (cancellation_reason IS NOT NULL)`. Create/update header DTOs omit it
- `legacy_issue_permits.cancelled_by` (`@APP_CHECKED`) — set from the request user on cancel; null when not cancelled. DB check: `(is_cancelled = true) = (cancelled_by IS NOT NULL)`. Create/update header DTOs omit it
- `POST /legacy-issue-permits/:id/cancel` — body `{ cancellationReason }`; sets `is_cancelled = true`, stores the reason, and sets `cancelled_by` to the actor (`cancel_legacy_issue_permit`); 409 if already cancelled
- `POST /legacy-issue-permits/:id/restore` — sets `is_cancelled = false` and clears `cancellation_reason` / `cancelled_by` (`restore_legacy_issue_permit`); 409 if not cancelled
- Migration note: before adding `legacy_issue_permit_cancellation_reason_required` / `legacy_issue_permit_cancelled_by_required`, backfill any existing cancelled rows with a non-null `cancellation_reason` (e.g. a placeholder) and `cancelled_by` (e.g. `created_by`) so the checks can be applied
- SST number allocation (`@APP_CHECKED`): client sends the paper number only (no trailing `-<digits>`). On create (and on update when SST is turned on or the paper number changes), the service takes a transaction advisory lock on the paper number, finds `max` existing SST suffix for that base, and stores `{paper}-{max+1}` (deleted suffixes are not reused). If SST stays on and the paper number is unchanged, the current stored suffix is kept. Turning SST off stores the bare paper number and fails if another normal permit already has it
- Migration backfill (edit generated SQL before `db:migrate`): set `permit_type` from old `work_order_number_type` (`base_contract` → `contract_review`, else → `maintenance_order`); null out maintenance type on former `base_contract` rows; rename `work_order_number` → `maintenance_order_number` and `work_order_number_type` → `maintenance_order_type`; recreate enum without `base_contract`; then add the new checks

### Warehouse (legacy receipt permits — reverse entry)

Temporary reverse-entry path for historical supplier invoices and addition permits. Via `POST /legacy-receipt-permits` with permission `add_legacy_receipt_permit`. Multipart: PDF + JSON `payload` (`supplierId`, `invoice`, `permits[]`). Creates in one transaction (no MPReq / RFQ):

- One completed MPO (`completed_at` = invoice `issuedAt`); lines merged per material (same selected unit → sum qty + cost-weighted average price; mixed units → convert to material base unit then merge). Shared helper: `mergePurchaseOrderLines`
- One MPR per permit (`quantity_rejected` 0) + one IVT (`transaction_type = receipt`, `legacy_number` = permit number). IVT item prices are the entered actual prices
- One `supplier_invoices` row linked to the MPO, with PDF under `uploads/supplier-invoices/`

Date mapping: invoice `issuedAt` → MPO `created_at` / `completed_at`, invoice `issued_at` / `created_at`. Each permit `receivedAt` → MPR `received_at` / `created_at` and IVT `created_at`. Permit calendar day must be on or after the invoice issue day.

Uniqueness: invoice number unique per supplier; `legacy_number` unique among existing IVTs and within the payload; no repeated material inside one permit. Units validated via `MaterialUnitValidationService`. MPO / MPR / IVT notes use `LEGACY_RECEIPT_IMPORT_NOTE` (distinct from `SEED_IMPORT_NOTE` so the deprecated seeded wipe scripts do not match). Does not update `materials.quantity` / `materials.unit_price` (same deferred rule as normal receipt → IVT).

### Purchasing

- Requests for quotation (`request_for_quotations` / items), separate from `supplier_quotation_emails` and from requisitions:
  - No requisition foreign key. An RFQ is created on its own
  - Header status is derived from timestamps: `open` (no `closed_at` or `cancelled_at`), `closed` (`closed_at`), `cancelled` (`cancelled_at`). `closed_at` and `cancelled_at` are exclusive. Header notes, material lines, and supplier quotations can change only while open
  - `request_for_quotation_items.unit_of_measurement_selected` (`@APP_CHECKED`): required; must be the material's base `unit_of_measurement` or one of its `material_unit_conversions`; `quantity_requested` is in this unit
  - One material per RFQ (database unique). A material line that already has a supplier quotation price cannot be removed or given a different material
- Supplier quotations (`supplier_quotations` / items): one row per `(request_for_quotation_id, supplier_id)`, edited in place. No quotation status
  - `valid_until`, `delivery_period_days`, `payment_terms`, and `delivery_terms` are optional. When set, `delivery_period_days` must be positive (database check)
  - `supplier_quotation_items.request_for_quotation_id` and `material_code` (`@COMPOSITE_FK_INTEGRITY_COPY`) — set them from the supplier quotation and the RFQ line on insert. The database rejects a line whose RFQ or material does not match
  - `supplier_quotation_items.unit_of_measurement_selected` (`@APP_CHECKED`): required; must be the material's base unit or one of its conversions. It may differ from the RFQ line's unit. `unit_price` is in this unit. No offered quantity and no allocation in this phase
- Material purchase order items (`material_purchase_order_items.supplier_quotation_item_id`) (`@APP_CHECKED`):
  - Nullable. Lines with no quotation stay valid. `mpoi_sqi_material_fk` skips the check when the id is null and, when set, requires `material_code` to match the quotation item
  - `supplier_quotations.supplier_id` must equal `material_purchase_orders.supplier_id` for every linked line. An order can mix quotation items from several RFQs when they belong to that same supplier
  - The linked request for quotation must not be cancelled (`cancelled_at` is null). Open and closed requests both remain valid. Supplier quotations have no submitted status; a priced `supplier_quotation_items` row is the selectable price
  - No quotation quantity allocation or remaining-quantity cap
  - API: `POST/GET/PATCH /request-for-quotations`, item routes, `POST :id/close|cancel`, and nested `supplier-quotations` (add supplier, patch, items). `GET /request-for-quotations/quotation-items?supplierId=&materialCode=` lists quotation lines for purchase-order linking and omits cancelled requests. Permissions: `add_request_for_quotation`, `read_request_for_quotations`, `update_request_for_quotation`
- Material purchase receipts (`material_purchase_receipts` / items):
  - Create via `POST /material-purchase-receipts` with permission `add_material_purchase_receipt`
  - Reject cancelled MPOs; require at least one line with `quantity_received + quantity_rejected > 0`
  - Cap: sum of `quantity_received + quantity_rejected` per PO line across all receipts ≤ `quantity_ordered` — convert both sides to the material's base unit when units differ
  - After insert, recompute MPO `completed_at` when every line is fully covered in base units
  - Inventory receipt (اذن إضافة) is separate: create from the receipt detail via `POST /inventory-transactions/from-material-purchase-receipt/:receiptId` (`add_inventory_transaction`) when no IVT exists yet; requires `legacyNumber`; 400 if every accepted qty is 0 or an IVT already exists
- Material receipt: sum of `quantity_received + quantity_rejected` per PO line ≤ `quantity_ordered` — convert both sides to the material's base unit when the receipt line's `unit_of_measurement_selected` differs from the order line's
- Product PO: one line per `(ppo_id, contract_item_id)` (DB unique)
- Product receipt: one receipt line per `product_unit_id`; unit's `contract_item_id` must match PO line
- Material purchase order items (`material_purchase_order_items`):
  - `unit_of_measurement_selected` (`@APP_CHECKED`): required; must be the material's base `unit_of_measurement` or one of its `material_unit_conversions`; `quantity_ordered` / `unit_price` are in this unit
- Posted MPO line correction (`PATCH /material-purchase-orders/:orderId/items/:itemId`, permission `correct_material_purchase_order_item`) (`@APP_CHECKED`):
  - Separate from the normal one-day whole-order update. Cancelled orders are refused; completed orders are allowed. This path does not stamp `updated_at`. `completed_at` is left unchanged unless the body sets `updateCompletedAt` to true, in which case it is recomputed from every receipt line in base units (set to now when every line is fully covered, otherwise cleared)
  - Body: `materialCode`, `unitOfMeasurementSelected`, `quantityOrdered`, `unitPrice`, `notes`, and optional `updateCompletedAt` (default false). Typed quantities are stored as entered (no unit conversion of the old number)
  - When the line has exactly one receipt item, that receipt's selected unit and `quantity_received` are set to the order line unit and ordered quantity. `quantity_rejected` is unchanged. More than one receipt line, or any non-zero rejected quantity, is rejected
  - When that receipt already has an inventory transaction, the one inventory item with the old material code is rewritten (material, unit, quantity = ordered, unit price via `convertUnitPrice`). Missing or ambiguous inventory lines, or a target material already on the transaction, are rejected. Unposted receipts update the receipt only
  - Supplier invoice rows are not written; order `total_amount` is recomputed. When the order already has payment terms, they are rechecked against the new VAT-inclusive grand total and the correction is rejected when they no longer cover it. Orders with no payment terms skip that check
  - Quotation link is cleared when the material changes. A single requisition allocation is resized to the new ordered base quantity (capped by the requisition). Multiple allocations reject material or ordered-quantity changes that break base-unit equality
  - Does **not** update `materials.quantity` / `materials.unit_price` (see deferred note under Caching)
- Material purchase order payment terms (`material_purchase_order_payment_terms`) (`@APP_CHECKED`):
  - Contractual slices on the order, not payables generated per receipt or invoice. `after_receipt` / `after_invoice` store a day offset; the due date is resolved later when that document exists
  - `POST /material-purchase-orders` requires delivery location and timing, and at least one payment slice. The set must cover the VAT-inclusive grand total (`total_amount * (1 + VAT_RATE)`, where `VAT_RATE` is the global constant) exactly. `total_amount` itself stays the pre-tax sum of line totals. Percentages are of that grand total (not of the remainder); fixed amounts are absolute. Compare at 6 decimal places
  - No remainder row: sum of fixed amounts + percentages of the grand total must equal the grand total
  - One remainder row: that sum must be strictly less than the grand total (the remainder is what is left, and must be positive). A remainder-only set is rejected
  - At most one advance, one on-receipt row, and one remainder; at most one row per day offset for each deferred event
  - Orders written outside this API (seeds) may omit delivery and payment rows; `GET` returns null delivery fields and `paymentTerms: []`
  - Re-check when order line totals change — a fixed amount can exceed a smaller grand total
  - `sequence_order`: display order within the order, assigned from the payload array (`index + 1`); not accepted from the client
  - A monthly schedule is stored as separate rows (for example 30, 60, 90, 120 days), not as a recurrence
- Material purchase receipt items (`material_purchase_receipt_items`):
  - `unit_of_measurement_selected` (`@APP_CHECKED`): required; independently selectable (need not match the parent order item's unit); must be the linked material's base unit or one of its conversions; `quantity_received` / `quantity_rejected` are in this unit
- Material purchase requisitions (`material_purchase_requisitions`):
  - Three parallel header gates (planning, inventory control, manager) via `approvalGateColumns` — each gate is `decision` / `decided_at` / `decided_by` / `decision_reason`
  - Overall status is derived: `rejected` if any gate is `rejected`; `approved` if all three are `approved`; else `pending`
  - First rejection is terminal — remaining pending gates stay pending forever; no further decisions or edits
  - Lock header/item edits once **any** gate leaves `pending`
  - Create/add/update item: material must exist and not be soft-deleted; unique material per requisition
  - `unit_of_measurement_selected` (`@APP_CHECKED`): required; must be the material's base `unit_of_measurement` or one of its `material_unit_conversions`; `quantity_requested` is in this unit
  - `for_stock` (`@APP_CHECKED`): boolean, default false. When true, the requisition is for stock: `production_sub_department` and `production_sub_department_manager_id` must both be null (DB check `mprq_for_stock_department`). When false, `production_sub_department` is required; manager snapshot may still be null if no live assignment exists. Create/update reject a payload that sets `for_stock` true and also sends a department. Turning stock on clears department and manager; turning stock off in the same request requires a department and re-snapshots that manager. Notes-only updates leave the flag and department alone
  - `production_sub_department_manager_id` (`@HISTORICAL_SNAPSHOT`): copy from `production_sub_department_managers.manager_id` on create when not for stock; re-copy only when `production_sub_department` changes while editable; clear to null when switching to stock; omit from update DTOs
  - Keep at least one item on the requisition (delete blocked when only one remains)
  - Gate decide is not idempotent — second decision on the same party returns 400
  - Rejecting a gate requires a non-empty `decision_reason`; approve stores `decision_reason` as null
  - `is_pre_go_live` (`@APP_CHECKED`): boolean, default false; set only by `npm run mark:pre-go-live-requisitions` (not in create/update DTOs). Flagged rows are fully read-only (header, items, and gate decisions rejected). Excluded from open-items (`listOpenItems`), MPO allocation validation, requisition follow-up report, and dashboard requisition counts. Requisition history keeps the rows, returns `isPreGoLive`, and buckets their quantity under `preGoLiveQuantity` (excluded from approved / pending / rejected qty). Script resets all three gates to `pending` (clears decided_at / decided_by / decision_reason) then sets the flag; aborts if any MPO allocation already links those requisitions
- `material_purchase_requisition_item_contract_items` (`@APP_CHECKED`):
  - Contract review line must not be cancelled at link time
  - Links are editable only before any requisition gate decision (same lock as header and item edits)
  - `quantity_allocated` is optional and informational, stored in the requisition line's `unit_of_measurement_selected`; not validated against `quantity_requested`
- `material_purchase_order_item_requisition_items` (`@APP_CHECKED`):
  - Written at MPO create (`POST /material-purchase-orders`) and on update (`PATCH /material-purchase-orders/:id`), nested `requisitionAllocations`
  - Update is allowed only until `createdAt` plus `MATERIAL_PURCHASE_ORDER_UPDATE_WINDOW_MS` (1 day). Reject when `cancelledAt` or `completedAt` is set, or the order already has a receipt or supplier invoice. `supplierId`, `code`, `createdAt`, and `createdBy` stay as created. `updatedAt` is null until the first successful update and is set to the current time on each update (receipts and invoices do not stamp it)
  - Every MPO line must include at least one allocation (create and update from open MPReq items only)
  - Parent requisition must be fully approved (all three `decision = 'approved'`) and not `is_pre_go_live`
  - Requisition item `material_code` must match the MPO line `material_code`
  - `quantity_allocated` is stored in the requisition line's `unit_of_measurement_selected` (junction has no unit column)
  - `SUM(quantity_allocated)` per requisition line ≤ `quantity_requested` (requisition line unit)
  - `SUM(quantity_allocated)` per MPO line must equal `quantity_ordered` — convert both sides to the material's base unit when units differ
  - Concurrent creates and updates: lock targeted requisition item rows (`FOR UPDATE`) and re-sum existing allocations inside the transaction before write. On update, that sum ignores this order's current allocations so the order does not count against itself. Open requisition lines used while editing pass `excludeMaterialPurchaseOrderId` so this order's allocations stay available
  - When MPO cancel is added later, allocation SUMs must ignore cancelled orders or remaining qty will stay consumed
- Supplier invoices (`supplier_invoices`) (`@APP_CHECKED`):
  - Create via authenticated multipart upload (`POST /supplier-invoices`): PDF required; `supplier_id` copied from the linked material purchase order (`@RFP_APP_CHECKED`); do not accept `supplier_id` from the client; reject cancelled orders; enforce unique `(supplier_id, invoice_number)` with a clear conflict message
  - `pdf_filename` optional on existing rows; set on create and/or via authenticated upload (`PATCH /supplier-invoices/:id/pdf`)
  - Attach or replace PDF on an existing invoice via `PATCH /supplier-invoices/:id/pdf`: app parses the ETA PDF and the user confirms; then overwrite `invoice_number`, `issued_at`, amount fields, and `pdf_filename` from the confirmed values; enforce unique `(supplier_id, invoice_number)` excluding the current row when the number changes
  - Accept PDF only (`application/pdf`), max 10 MB; store under `uploads/supplier-invoices/` as `{supplierCode}_{invoiceNumber}_{shortId}.pdf` (storage key only; display/download name is built by the client); upload and replace use the same path (save → update row → delete previous file if any)
  - Legacy PDFs from a source folder were linked by the deprecated `scripts/_deprecated/seeding/seed-invoice-pdfs.ts` (matches `data/_deprecated/invoices/totals.xlsx` to `supplier_invoices`, copies into `uploads/supplier-invoices/` with the same `{supplierCode}_{invoiceNumber}_{shortId}.pdf` naming, then sets `pdf_filename`)
  - Replacing a PDF deletes the previous file on disk after the new file is saved successfully
  - Download is authenticated (`GET /supplier-invoices/:id/pdf`); do not rely on public static serving for invoice PDFs

### Outsourcing

- Manufactured-material BOMs are managed by Nest module / route `mm-boms` (`MmBoms*`); table remains `manufactured_material_boms` (`mm` = manufactured material)
- `manufactured_material_boms.manufactured_material_code` — must have `materials.material_type = 'manufactured_material'`
- `manufactured_material_boms.material_code` — must not be a manufactured material (raw materials / spare parts / tools and equipment / supplied products only); direct self-reference is also DB-checked
- Deleting an MM BOM item requires `delete_manufactured_material_bom` (`DELETE /mm-boms/:itemId`)
- `outsourcing_order_items.manufactured_material_code` — must have `materials.material_type = 'manufactured_material'`
- `outsourcing_order_items.unit_of_measurement_selected` (`@APP_CHECKED`): required; must be the manufactured material's base unit or one of its conversions; `quantity_ordered` / `unit_manufacturing_cost` are in this unit
- `outsourcing_receipt_items.unit_of_measurement_selected` (`@APP_CHECKED`): required; independently selectable (need not match the parent order item's unit); must be the linked material's base unit or one of its conversions; `quantity_received` / `quantity_rejected` are in this unit
- Materials issued to the supplier are recorded as an `inventory_transactions` header (`transaction_type = 'issue'`) linked via `outsourcing_order_id` — no separate issue header table (mirrors the maintenance order flow)
- `inventory_transaction_items.material_code` — when the header's `outsourcing_order_id` is set, must exist in the `manufactured_material_boms` of one of the order's manufactured materials
- Issue quantities — pre-fill from `manufactured_material_boms.quantity_required ×` remaining ordered qty; user may adjust before confirming
- Outsourcing receipt: sum of `quantity_received + quantity_rejected` per order line ≤ `quantity_ordered` — convert both sides to the material's base unit when the receipt line's `unit_of_measurement_selected` differs from the order line's

### Production

- `product_dimensions` CRUD is isolated from `update_product`: `POST /products/:code/dimensions` requires `add_product_dimension`; `PUT /products/:code/dimensions/:dimensionId` requires `update_product_dimension`; `GET .../:dimensionId/delete-impact` and `DELETE .../:dimensionId` require `delete_product_dimension`. `GET /products/:code/dimensions` (`read_products`) adds `hasBomItems` per row.
  - Measurements are unique per product: `(product_code, length, depth, diameter, height)` with `NULLS NOT DISTINCT`, so two cylindrical rows with the same diameter and height collide, as do two rectangular rows with the same length, depth, and height. Create and update reject a duplicate with 409.
  - Update replaces measurements, `notes`, and `is_standard` (`isStandard` null/omitted leaves the flag). Same XOR rule as create (`length` + `depth` or `diameter`; `height` required); switching rectangular <-> cylindrical clears the other side. Sales lines (inquiry/preview/offer/contract items) join the dimension live by ID, so a measurement correction shows on those documents; in-use dimensions are not blocked. `bom_status` is unchanged.
  - Delete is a hard delete (no `deleted_at`). Body `confirmationCode` must equal the product code. Blocked with 409 when any `product_standard_boms` row, or any `inquiry_items` / `preview_items` / `offer_items` / `contract_items` row (including cancelled contract lines), references the dimension. The impact check is hardcoded in `ProductsService.collectDimensionDeleteImpact`; update it when a new table references `product_dimensions.id`. The app disables the delete button when `hasBomItems` is true.
- `product_dimensions.is_standard` — independent boolean flag; any number of dimensions on the same product may be standard (including none). Create and update set the flag on that row only and do not clear siblings
- `product_dimensions.bom_status` — enum `draft` | `in_review` | `ready` for the dimension's standard BOM readiness (does not block sales/production use or BOM edits; `ready` is required only to generate a contract review BOQ). Default `draft` on create and for existing rows. Free select via `PATCH /boms/:dimensionId/status` (`set_product_bom_status`) in any direction. Editing dimension fields (measurements, notes, `isStandard`) does not change status. When status is `ready` and a BOM write actually inserts/updates/deletes a line (`create`, `append`, `replace-department` with real changes, `updateItem`, `deleteItem`, `deleteAll`), the server sets status to `in_review` in the same transaction (no extra permission). A no-op replace-department does not demote.
- `product_standard_boms.product_dimension_id` — parent product must have `products.source_type = 'manufactured'`
- `product_standard_boms.quantity_required` — stored in `unit_of_measurement_selected` (or base unit when null). Must be > 0 when `no_longer_used` is false.
- `product_standard_boms.legacy_quantity` — stored in the same unit as `quantity_required`. Optional (null or >= 0) on an active line. Required and > 0 when `no_longer_used` is true. Comparison only; costing does not use it.
- `product_standard_boms.no_longer_used` — not null, default false. Marks a line that is no longer used and is kept only so legacy mode can show the old quantity.
  - `false`: `quantity_required` > 0, and `legacy_quantity` stays optional
  - `true`: `quantity_required` = 0 and `legacy_quantity` > 0
  - DB check `psb_no_longer_used_check`. The same rule is rejected with `BadRequestException` on BOM create, append, update, and replace-department. An omitted flag is treated as false.
  - Costing and suggested price still sum `quantity_required`, so a retired line contributes 0. Bringing the material back updates the same row (clear the flag and set a new quantity); the unique key is `(product_dimension_id, material_code, production_sub_department)`.
  - `POST /boms/:dimensionId/copy-from` copies every source line into an empty target dimension, including retired lines and their `legacy_quantity` / `no_longer_used` values (notes are not copied).
- `product_standard_boms.mm_sourcing_type` (`@APP_CHECKED`):
  - Nullable enum: `purchased` | `internally_manufactured` | `externally_manufactured`
  - Non-null **iff** the line's material has `materials.material_type = 'manufactured_material'`; must be null for raw materials / spare parts / tools and equipment / supplied products
  - Validated on BOM create / append / update / replace-department
  - Costing behavior (BOM get + app display):
    - `purchased` — price the MM by its own unit price (costing method); ignore `manufactured_material_boms`; no manufacturing cost
    - `internally_manufactured` — flatten `manufactured_material_boms` component costs only; no manufacturing cost
    - `externally_manufactured` — flatten recipe **plus** manufacturing cost = last non-cancelled `outsourcing_order_items.unit_manufacturing_cost` for that MM (normalized to base unit), same pattern as last purchase price. When that last outsourcing cost is missing, BOM display may use `materials.market_manufacturing_cost` as a per-row override (page state only; not persisted on the BOM)
  - Legacy MM lines may still be null until the user re-selects; treat like purchased for costing (own price, no recipe, no mfg cost)
  - Internal/external lines should have a recipe in `manufactured_material_boms`; empty recipe yields component cost 0 (not hard-blocked)
  - MM recipe quantities are per one **base** unit of the manufactured material. Scale component requirements by the product BOM line quantity converted to that base unit, not by the entered quantity when the line uses an alternate unit.
- One living `production_plans` header per `production_sub_department`. The header is auto-created on first board, eligible, or batch write and does not store `created_at` or `created_by`. Customer name is read from `contracts.customer_id`. Work-order date is read from `contracts.started_at`. Weekly placement uses `production_plan_batches.planned_delivery_date`; a null date is the undated bucket. Batch state (open, overdue, completed, cancelled) and completion percentage are derived from children and are not stored. Overdue is a flag only and does not block work
- Production board: `GET /production-plans/board` takes `department`, `status` (default `open`), and an inclusive planned-delivery range `from` / `to` (undated batches are excluded when a range is set). Batch state: `cancelled` when the batch is cancelled or every unit row is cancelled and every material line has remaining qty 0 with no completed or carried-over qty; else `open` when any unit row is open or any material remaining qty is greater than 0; else `completed` when any unit row is completed or any material `completed_quantity` is greater than 0; else `carried_over`. `overdue` is an open batch whose planned delivery date is before today. The rule exists in `deriveBatchState` and in SQL in `batchStatusCondition`; change both together. Cells return completed over total: units count rows, materials sum `completed_quantity` over `quantity - cancelled_quantity - carried_over_quantity` per unit of measurement. Carried-over unit rows are left out of the cells, `grandTotal`, and `completedPercent`. Cancelled unit rows are left out of the total, except on `cancelled` batches, where cancelled unit rows still count. Material categories stay on the row even when progress total is 0 so the cell can still open the batch items. Board rows return `carriedOverUnitCount` and `carriedOverMaterialCount` (`carriedOverMaterialCount` counts material lines with `carried_over_quantity` greater than 0). `grandTotal` is the sum of the row's counted cells (units plus material quantities as entered, with no unit conversion), and `completedPercent` is its completed over total. Board rows and `GET /production-plans/batches/:id` return `cancelledAt`, `cancellationReason`, and `cancelledByUser` (`id`, `name`) when the batch itself was cancelled; those fields stay null when the batch is cancelled only because every row is cancelled. `GET /production-plans/batches/:id` also returns `createdAt`, `createdByUser` (`id`, `name`), and `carriedOverFromBatch` (`id`, `batchNumber`) when this batch was created by carry-over
- A batch must have at least one unit row or one material line. Same contract may appear on several department plans, and more than once on one department when delivery is split
- `production_plan_batches.contract_id` — required. Cancel sets `cancelled_at`, `cancelled_by`, and `cancellation_reason` together
- `production_plan_batches.carried_over_from_batch_id` (`@APP_CHECKED`) — set only when carry-over inserts the successor batch. Must point at another batch on the same `plan_id` and `contract_id`. Null when the batch was created by Add batch. Older carry-over batches may stay null. The DB rejects a batch pointing at itself
- Batch header fields are updated separately on a non-cancelled batch: `PATCH /production-plans/batches/:id/current-action` (`update_production_plan_current_action`), `PATCH .../delivery-date` (`update_production_plan_delivery_date`), and `PATCH .../notes` (`update_production_plan_notes`). Empty current action and notes trim to null. Week number and overdue stay derived from `planned_delivery_date`
- `POST /production-plans/batches/:id/units/complete` (`complete_production_plan_unit`) and `POST .../units/cancel` (`cancel_production_plan_unit`) take `{ itemIds }` of open unit rows on a non-cancelled batch. Empty, unknown, or already-closed ids are rejected. Completing still sets `product_units.production_finished_at` only when that unit has no remaining open plan items on any department
- `PATCH /production-plans/batches/:id/materials/:itemId/completed-quantity` (`complete_production_plan_material_item`) and `PATCH .../cancelled-quantity` (`cancel_production_plan_material_item`) take `{ quantity }` and overwrite that progress total on a material line of a non-cancelled batch. The line is open while remaining qty (`quantity - completed_quantity - cancelled_quantity - carried_over_quantity`) is greater than 0. Closed lines (remaining 0) are rejected. The new total may go up or down. Negative values and a sum of completed, cancelled, and carried-over above planned `quantity` are rejected
- `PATCH /production-plans/batches/:id/units/:itemId/notes` and `PATCH .../materials/:itemId/notes` (`update_production_plan_item_notes`) update notes on one open unit row or one material line with remaining qty greater than 0 of a non-cancelled batch. Closed rows are rejected. Empty notes trim to null. `GET /production-plans/batches/:id` returns `completedByUser`, `cancelledByUser`, and `carriedOverByUser` (`id`, `name`) on each unit row when the actor is stored, and returns `completedQuantity`, `cancelledQuantity`, `carriedOverQuantity`, and `remainingQuantity` on each material line
- `production_plan_items.plan_id` / `production_plan_material_items.plan_id` (`@COMPOSITE_FK_INTEGRITY_COPY`) — must equal `production_plan_batches.plan_id`. Set from the parent batch on insert
- Unit plan rows are in exactly one state: open, completed, cancelled, or carried over. At most one of `completed_at`, `cancelled_at`, `carried_over_at` may be set. Carry-over keeps the old unit row and inserts a new row on the new batch. Carry-over sets `carried_over_at` and `carried_over_by` together. The new batch stores `carried_over_from_batch_id` of the source batch.
- `production_plan_items` `completed_by`, `cancelled_by`, and `carried_over_by` (`@APP_CHECKED`) — set from the request user when a production-plan write completes, cancels, or carries over the unit row, including batch cancel. Null when the timestamp is null. DB checks reject an actor without its timestamp. Older closed rows and contract-review cascade cancels may have the timestamp without the actor
- `production_plan_items.product_unit_id` — unit belongs to the batch `contract_id`, is not cancelled, and the product `source_type = manufactured`. Same unit at most once per department among rows that are not cancelled and not carried over. A completed row still occupies that slot. `GET /production-plans/eligible` returns those occupying units with `alreadyPlanned` so the add-batch UI can disable them. Production routes are not linked to plan completion in this phase. Completing a unit item sets `product_units.production_finished_at` only when that unit has no remaining open plan items on any department
- `production_plan_material_items.contract_item_id` — material line belongs to the batch contract, is active, `item_type = material`, and `materials.material_type = manufactured_material`. `unit_of_measurement_selected` is the material's base unit or one of its conversions. Planned `quantity` stays unchanged. `completed_quantity`, `cancelled_quantity`, and `carried_over_quantity` (`@APP_CHECKED`) are non-null and default 0; each is `>= 0` and their sum cannot exceed `quantity`. Remaining qty is derived and is not stored. Across batches of the same department, a line occupies `completed_quantity + remaining`. Cancelled and carried-over qty are free. The summed amount for one contract item cannot exceed that line quantity in base units. Carry-over sets `carried_over_quantity` to the remaining qty and inserts a successor line with planned qty equal to that remaining. Batch cancel and contract-review cancel keep `completed_quantity` and set `cancelled_quantity` so remaining becomes 0
- Migration note: before dropping material-item timestamp and actor columns, backfill existing rows. Completed rows keep `completed_quantity` (or planned `quantity` if it is null) and set cancelled/carried-over to 0. Cancelled rows keep existing completed qty or 0 and set cancelled qty to planned minus completed. Carried-over rows keep existing completed qty or 0 and set carried-over qty to planned minus completed. Open rows keep completed qty or 0 and set cancelled/carried-over to 0
- `product_production_routes.sequence_order` — must be in a step order
- `product_production_routes.completion_percentage` — routes for a product must sum to 100%; validate on route create/update/delete

### Users & roles

- `users.is_login_enabled` — paired with `password` (DB-checked via `users_login_enabled_check`): when true, `password` and (`email` or `phone`) are required; when false, `password` must be NULL (employee-only records with no system access; email/phone remain optional)
- `users.role_id` — required for login-enabled non-admin users; must be NULL for admins and for users with `is_login_enabled = false` (DB-checked via `users_admin_or_role_check`)
- `users.production_sub_department` — required if `department_id = PRODUCTION_DEPARTMENT_ID`
- `roles.max_discount_pct` — cap company negotiation rounds and direct contract review discounts; `NULL` = no discount; admins exempt
- `roles.department_id` — when set, user's `department_id` must match on role assignment
- Role hard delete (`DELETE /roles/:id`, `delete_role`) — allowed only when no `users.role_id` points at the role, including soft-deleted users; deletes `permissions` rows for that role in the same transaction. `GET /roles/:id` returns `assignedUserCount` with that same unfiltered count

### Sales line shape (`inquiry_items` / `offer_items` / `contract_items`)

- `item_type` is `product` or `material` (DB enum `line_item_type`). Exclusive-or shape is DB-checked: product lines require `product_dimension_id` + `product_code` with material columns null; material lines require `material_code` + `unit_of_measurement_selected` with product columns null
- `quantity` is numeric. Product lines must be whole numbers (DB check `quantity = trunc(quantity)` plus service). Material lines may be decimal
- Material `unit_of_measurement_selected` (`@APP_CHECKED`): must be the material's base unit or one of its conversions; quantity and price are stored in that entered unit
- One material per parent: unique `(inquiry_id|offer_id, material_code)`; on contracts a partial unique index allows one active (`cancelled_at IS NULL`) material line per `(contract_id, material_code)`
- `preview_items` stays product-only
- Any non-deleted material may be sold. Offer/contract `discount_pct` applies to material lines the same as product lines
- `product_units` / `product_purchase_order_items` / `delivery_material_items` / `customer_reception_material_items` reference `contract_items.id` with a plain FK; the product-vs-material line check is `@APP_CHECKED` in the service
- **UI classification (app-only):** sales UIs split lines into Product, Material, and Supplied product. Supplied-product lines stay `item_type = material` with `materials.material_type = supplied_products`; warehouse Material lines use the other four material types. Fulfillment is unchanged (stock issue / `delivery_material_items` / receptions). Contract GET exposes `material.materialType` so the client can classify. Future inquiry/offer UIs should use the same three-way split; do not add a third `line_item_type`. See Materials → **Important (temporary)** for why supplied products live in `materials` today

### Contract reviews

**Important (temporary):** Legacy create currently allows missing per-line `unit_price` (and a null `total_amount` when any active line is unpriced) and never records `delivery_address_id`. That is a paper-backfill concession so incomplete historical contract reviews can still be entered. It is **not** the long-term model: ERP-native create must require `unit_price` (`@APP_CHECKED`), and reporting/invoicing that sums `contracts.total_amount` must treat null as "not priced", not zero. Revisit once legacy capture is done or prices/addresses are backfilled — do not copy these relaxations onto ERP-native flows.

- Contract review reads: `GET /contracts` and `GET /contracts/:id` require `read_contracts`. List keyword search covers code, legacy number, legacy work order number, and notes. `status` is `open` (no `completed_at` and no `cancelled_at`), `completed`, or `cancelled`. `GET /contracts/:id` sets `isInUse` on each product unit when that unit is referenced by a production plan, delivery, installation, customer reception, product purchase receipt, or maintenance order, and on each line when the line itself is referenced by a material requisition allocation, product purchase order, `delivery_material_items`, `customer_reception_material_items`, or `production_plan_material_items`, or when any of its units is in use
- Contract review BOQ: `GET /contracts/:id/boq?items=<contractItemId>:<quantity>,…` requires `generate_boq` and stores nothing. Rejects cancelled reviews, lines that are not active product lines of the review, and any dimension whose `bom_status` is not `ready`. Quantities are positive whole numbers and cannot exceed the contract line's `quantity`. Active BOM lines are converted to base units and multiplied by the requested quantity; internally/externally manufactured materials expand into their recipe components. Results are summed per department and overall; a line that yields no materials is listed in `skipped`
- Contract review cancel: `POST /contracts/:id/cancel` requires `cancel_contract`. Allowed only while the review is open. Body `{ cancellationReason, cancelUnitsAndPlans }`; `cancellationReason` is required (trimmed, non-empty). Sets header `cancelled_at`, `cancelled_by`, and `cancellation_reason`; if `started_at` is in the future, `cancelled_at` is stamped as `started_at`. Cancels currently active `contract_items` (`cancelled_at` only; `cancelled_by` / `cancellation_reason` stay null) and sets `total_amount` to `0`. When `cancelUnitsAndPlans` is true, also cancels active product units of the review, their open production-plan unit rows, and remaining qty on production-plan material lines of that contract by keeping completed qty and moving remaining into `cancelled_quantity`. Completed and carried-over unit rows stay unchanged. Material lines with remaining 0 stay unchanged. Batches themselves are not cancelled in this phase. When false, units and plan rows are left unchanged. Receptions, deliveries, installations, purchase links, stock issues, and maintenance orders are not blocked and are not changed. 409 if already cancelled or completed. Cancel fields are omitted from create/update DTOs
- `contracts.cancelled_at` / `cancelled_by` / `cancellation_reason` (`@APP_CHECKED`) — written only by cancel; reason and actor required when cancelled; omit from generic create/update DTOs
- Legacy create: `POST /contracts/legacy` requires `add_legacy_contract`. It omits `inquiry_id`, `preview_id`, `offer_id`, `discount_pct`, and `delivery_address_id` (always stored null; not recorded). `legacy_number` and `legacy_work_order_number` are required and unique. `created_at`, `started_at`, and `delivery_time` are client dates with order `created_at <= started_at <= delivery_time`. Product lines store `product_code` from the dimension and insert one `product_units` row per quantity. Material lines store `material_code` + selected unit and create no units. `unit_price` is optional per line (temporary; see note above). `total_amount` is the sum of active line amounts, or null when any active line has no `unit_price`
- Legacy update: `PATCH /contracts/legacy/:id` requires `update_legacy_contract`. Allowed only for an open legacy contract review (`legacy_number` set, no `inquiry_id`, not cancelled or completed). Same header/line/unit rules as create. Line `item_type` cannot change in place. `code`, `created_by`, inquiry/preview/offer, discount, and delivery address stay unchanged. Optional `id` on each update item and unit matches a kept row; omitted ids insert. Unchanged kept rows are left in place. A kept unit whose serial or supplier serial differs from the stored value is rejected. Write order frees codes before reassignment: delete removed `contract_items` (after their `product_units`) before updating kept-line `material_code`; kept lines that change `material_code` are applied in dependency order (a line that frees a code before the line that takes it). 409 if kept material codes form a swap/cycle (save one material change at a time); if a removed unit is referenced by a production plan, delivery, installation, customer reception, product purchase receipt, or maintenance order; if a removed line is referenced by a material requisition allocation, product purchase order, `delivery_material_items`, `customer_reception_material_items`, or `production_plan_material_items`; if `product_dimension_id` / material identity would change on a line that has any of those links; if changing `material_code` while the old code still has net issued on `inventory_transactions.contract_id`; or if removing / reducing a material line would go below net issued for that contract and material (quantity checks use the material that remains on the line). Reducing a product line quantity may drop unused units; in-use units stay on the line, and quantity cannot go below the in-use unit count
- Legacy single-line update: `PATCH /contracts/legacy/:id/items/:itemId` requires `update_legacy_contract_item`. Same open-legacy gate and the same line/unit rules as full update, except other lines stay unchanged, material uniqueness and new serials are checked against the rest of that contract, and `product_dimension_id` (including a product change) may change even when the line or its units are used in a later workflow. The replacement product must keep the same `source_type` as the current product so kept serials and supplier serials stay valid. `contract_items.product_code` stays in sync with the new dimension. Material identity change stays blocked when the line is referenced or the old material still has net issued quantity. `total_amount` is recalculated from the remaining active lines
- Legacy create step checks (`add_legacy_contract`, no writes): `POST /contracts/legacy/validate-contract` (customer, date order, unique legacy numbers), `POST /contracts/legacy/validate-items` (dimensions/materials exist and not deleted; material units valid; no duplicate materials), `POST /contracts/legacy/validate-units` (product unit/quantity rules, serial uniqueness in payload and against `product_units`; material lines skip serials)
- Legacy update step checks (`update_legacy_contract`, no writes): `POST /contracts/legacy/:id/validate-contract`, `POST /contracts/legacy/:id/validate-items`, and `POST /contracts/legacy/:id/validate-units` use the same rules; header and units uniqueness excludes that contract. Validate-units also rejects a kept unit whose serial or supplier serial changed
- `contracts.inquiry_id` — required on normal create once the contracts service exists. Null only for legacy contract reviews
- `contracts.legacy_number` / `contracts.legacy_work_order_number` — optional paper identifiers; unique when present; null or non-blank (DB-checked). Null on ERP-native contract reviews
- `contracts.delivery_address_id` — when set, must belong to `contracts.customer_id`. Null means fulfillment at the factory on ERP-native contract reviews; on legacy (`legacy_number` set) it is never recorded
- `contract_items.unit_price` (`@APP_CHECKED`) — required on ERP-native contract reviews; nullable on legacy
- `contracts.discount_pct` — when `offer_id` set, must match `offers.discount_pct`; when null offer, set on create with role cap
- Native line edits (future): cancel the old `contract_items` row first, then insert the replacement only when the old material's net issue is zero, or when the replacement keeps the same `material_code` and still covers that issue (cancel-then-insert already satisfies `contract_items_active_material_unique`)
- Completion (future service): every active product unit received **and** every active material line has delivered quantity ≥ ordered. Net issued must always be ≥ delivered for each material

### Deliveries & installations

- `delivery_items.product_unit_id` / `installation_items.product_unit_id` — unit must belong to parent `contract_id`. History rows stay after a customer return; at most one open delivery / installation per unit (service-enforced). Net delivered material quantity subtracts customer returns so returned quantities can be delivered again
- `product_units.contract_item_id` / `product_purchase_order_items.contract_item_id` (`@APP_CHECKED`) — must reference a product line (`item_type = product`)
- `delivery_material_items` (`@APP_CHECKED`): `contract_item_id` must be a material line on the parent delivery's `contract_id`; `unit_of_measurement_selected` is required and must be the material's base unit or one of its conversions (may differ from the contract line's unit); quantity is in that row's unit; cumulative quantity across non-cancelled deliveries for that line is capped by net issued for the contract and material (issue − return, compared in base units). Cannot cancel a delivery or reduce a material line below the quantity already on `customer_reception_material_items` for that delivery (base units). Completing a delivery does **not** create the inventory issue
- Site address from `contracts.delivery_address_id` when set (not stored on delivery/installation). Null means fulfillment at the factory on ERP-native contract reviews; on legacy it is not recorded

### Customer receptions

- Customer reception reads: `GET /customer-receptions` and `GET /customer-receptions/:id` require `read_customer_receptions`. List keyword search covers `code`, `notes`, and `legacy_number` (partial, case-insensitive). Equality filters include `customerId` (join on `contracts.customer_id` via `contract_id`), `deliveryId`, and `installationId`. Detail returns product-unit lines (serials, product, dimension) and material quantity lines (quantity in `unit_of_measurement_selected`, material). Header includes `contract` and hoisted `customer`
- Customer reception writes: `GET /customer-receptions/next-legacy-number` and `POST /customer-receptions` require `add_customer_reception`; `PATCH /customer-receptions/:id` requires `update_customer_reception`. Create requires `contractId`, non-blank unique text `legacyNumber` (trimmed), `receivedAt`, and at least one product unit or material quantity line. Update may change `receivedAt`, `notes`, and lines; `contractId` and `legacyNumber` stay fixed. Delivery/installation are omitted on this write path (always null until those modules ship). Cancelled contracts are rejected; cancelled contract lines / product units are rejected
- `customer_receptions.contract_id` (`@APP_CHECKED`) — required; every product unit and material line must belong to this contract. Customer is derived from the contract (no `customer_id` on the reception header)
- `customer_receptions.legacy_number` (`@APP_CHECKED`) — text column; required on the current create API (non-blank after trim, unique; DB check `customer_receptions_legacy_number_nonblank`); null remains valid in schema for older ERP-native rows; next value via `GET /customer-receptions/next-legacy-number` (numeric `max + 1` over digit-only values, or `1` when none). Sorting by it is alphabetical
- When `delivery_id` / `installation_id` set, all product items must be on that delivery/installation
- `customer_reception_material_items` (`@APP_CHECKED`): `contract_item_id` must be a material line; `unit_of_measurement_selected` is required and must be the material's base unit or one of its conversions; quantity is in that row's unit. **Current write API (v1):** cumulative **net** received quantity (received minus customer returns, base units) is capped by the **contract line quantity** (not net issued / delivery). Intended later: when parent has `delivery_id`, the line must appear on that delivery and cumulative net received is capped by net delivered quantity on that delivery; when `delivery_id` is null, cumulative net received is capped by net issued for the contract line (base units)
- `product_units.customer_received_at` (`@CACHING_APP_SYNCED`) — set to the open reception `received_at` for product units on the voucher (create, and kept/added units on update, including when only the date changes); cleared when a unit is removed from the voucher or returned (cancelled units are left untouched). A product unit may appear on many historical reception lines, but at most one open handover (service-enforced: reception line with no matching `customer_return_items` row). Receptions do **not** write `warranty_started_at`, which stays isolated
- Reception update cannot remove a product line that has a return, or reduce a material line below quantity already returned against that reception line
- Contract detail (`GET /contracts/:id`) exposes per product unit `customerReceivedAt` (null when not currently received; the reception form locks units taken by another open voucher) and per material line `quantityReceived` / `quantityRemaining` (in the line's `unit_of_measurement_selected`) from net receptions minus returns, plus `material.unitConversions` for reception forms
- Reject cancelling delivery/installation referenced by a reception; reject reducing a delivery material line below net received quantity on that delivery

### Customer returns

- Customer return reads: `GET /customer-returns`, `GET /customer-returns/:id`, and `GET /customer-returns/returnable/:contractId` require `read_customer_returns`. List keyword search covers `code` and `notes`. Equality filters include `customerId` (join on `contracts.customer_id` via `contract_id`) and `contractId`. `excludeReturnId` on returnable keeps that voucher's lines available while editing
- Customer return writes: `POST /customer-returns` requires `add_customer_return`; `PATCH /customer-returns/:id` requires `update_customer_return`. Create requires `contractId`, `returnedAt`, and at least one product or material line. Update may change `returnedAt`, `notes`, and lines; `contractId` stays fixed. No delete. No paper `legacy_number`. Cancelled and completed contracts are allowed; a return on a completed open review clears `completed_at`. Re-reception stays blocked while the contract is cancelled
- Header is the contract. Each product line stores `customer_reception_item_id` (unique: one reception line returned at most once). Each material line stores `customer_reception_material_item_id` plus quantity in `unit_of_measurement_selected`. Parent reception must belong to the return contract. `returned_at` must be on or after each parent reception `received_at`. Returnable material qty is received on that parent line minus already returned against it (base units)
- Creating or adding a product return line clears `customer_received_at`, `delivered_at`, and `installed_at`. Removing a return line restores those caches from the parent reception / latest completed delivery and installation. Update cannot drop a product return if the unit was received again, or reduce returned material qty if later receptions would exceed the contract line
- Customer returns do **not** write inventory or `materials.quantity`. Warehouse inspection/restock is a later cycle
- Follow-up report received quantities use net received (open product reception lines; material receptions minus returns)

### Maintenance

- `maintenance_order_items.product_unit_id` — belongs to MO `customer_id`; not cancelled; in-warranty rules when `in_warranty`; address match when `service_contract`
- `maintenance_order_materials` — one row per material per order (DB unique); repeated use of the same material accumulates into that row's `quantity`
- `maintenance_order_materials.unit_of_measurement_selected` (`@APP_CHECKED`): required; must be the material's base `unit_of_measurement` or one of its `material_unit_conversions`; `quantity` / `unit_price` are in this unit

### Categories

- `material_category_mains.legacy_code` / `product_category_mains.legacy_code` — unique across mains of that domain (`@APP_CHECKED`; also DB-unique)
- `material_category_subs.legacy_code` / `product_category_subs.legacy_code` — unique within the parent main (`@APP_CHECKED`; also DB unique on `(main_category_id, legacy_code)`)
- Sub `main_category_id` must exist in the matching mains table on create/update; a sub may move to another main when the new `(main, legacy_code)` pair is free. Materials and products store only `sub_category_id`, so a move does not rewrite those rows
- Category rows are not deleted through the API; unused categories stay in the tree

### Product dimension drawings (`product_dimension_drawings`)

Working drawing files on a catalog dimension. Flat list, no revisions; files are independent (an SLDASM does not pull sibling parts).

- `title` is trimmed, required, max 200 characters, not unique. PATCH changes the title only; replacing a file means delete and upload.
- Allowed extensions (case-insensitive, checked on the original filename because CAD types arrive as a generic binary): `pdf`, `jpg`, `jpeg`, `png`, `webp`, `dxf`, `sldprt`, `sldasm`, `slddrw`. Max 10 MB per file.
- `stored_filename` is `uuid + lowercase extension` under `uploads/product-dimension-drawings/`. Files are served only through the authenticated download endpoint, which uses `original_filename` as the download name.
- The dimension must belong to the product code in the URL.
- File kinds (`all`, `pdf`, `image`, `dxf`, `sldprt`, `sldasm`, `slddrw`) are derived from the extension and are not stored. `GET .../drawings/archive?kind=` streams a zip of the matching files (`all` means every file) named by `original_filename` (duplicates get ` (2)`, ` (3)`); files missing on disk are skipped and no match returns 404. It requires `read_product_dimension_drawings`.
- Deleting a dimension removes its drawing rows in the same transaction and unlinks the files after commit. Drawings do not block dimension delete.

### Catalog pricing

- `products.pricing_factor` — nullable; omit from create/update DTOs; set only via dedicated endpoint with `set_product_pricing_factor`; omit from product/BOM API responses unless the caller is admin or has `read_product_pricing_factor` / `set_product_pricing_factor`
- Suggested price (when `pricing_factor` is set) = `SUM(convert_to_base(bom.quantity_required, bom.unit_of_measurement_selected) × materials.unit_price) × products.pricing_factor` for selected dimension

### Materials

**Important (temporary):** The natural model for supplied (resale) goods is the product catalog: `products` with `source_type = imported`, using product purchasing and serial / `product_units` tracking. By administrative decision they currently live as `materials` with `material_type = supplied_products`, and therefore follow ordinary inventory movements and the material purchasing cycle like other materials. Trade-offs: the product purchasing path is not applied as designed, and these items cannot use product units or serial tracking. This placement is temporary; the intent is to restore supplied products to the product lifecycle and product purchasing path later. One-time seed helper (deprecated, archived under `scripts/_deprecated/`): `scripts/_deprecated/others/create-supplied-products-from-imported.ts` (active imported products → `supplied_products` materials).

**Note (unplanned):** `tools_and_equipment` is a material type today and uses traditional stock movements. Longer term they likely need a custody / asset lifecycle separate from ordinary inventory issues (possibly a dedicated table). No design or schedule yet — do not invent a special path until planned.

- `materials.code` — random unique 6-digit string (`100000`–`999999`) generated on create; omit from create/update DTOs; immutable
- `materials.sub_category_id` — must exist in `material_category_subs` on create/update
- `unit_price`, `quantity`, `opening_unit_price`, `opening_quantity` — not accepted on create/update DTOs
- Last purchase price — `GET /materials/:code/last-purchase-price` (`read_material_purchase_orders`); newest non-cancelled `material_purchase_order_items` line for the material (by `material_purchase_orders.created_at`), with `unit_price` converted to the material's base unit; response `{ unitPrice, purchasedAt, supplierName }` (all null when never purchased). Not the same as `materials.unit_price` (inventory cost cache). Separate from `GET /materials/:code` so callers without this permission never receive it
- `materials.market_unit_price` / `market_unit_price_set_at` / `market_unit_price_set_by` — omit from create/update DTOs; set only via `PATCH /materials/:code/market-price` (`set_material_market_price`); stored in the material's base unit; all three columns are set together or all null (DB-checked)
- `materials.market_manufacturing_cost` / `market_manufacturing_cost_set_at` / `market_manufacturing_cost_set_by` (`@APP_CHECKED`) — omit from create/update DTOs; set only via `PATCH /materials/:code/market-manufacturing-cost` (`set_material_market_price`); manufactured materials only (400 otherwise); stored in the material's base unit; all three columns are set together or all null (DB-checked). This is the outsourcing processing fee, not `market_unit_price` (buying the finished item). Cleared when leaving `manufactured_material` via `PATCH /materials/:code/material-type`
- `materials.material_type` — immutable via `PUT /materials/:code`; changed only via `PATCH /materials/:code/material-type` (`set_material_type`). Preview via `GET /materials/:code/material-type/impact?targetType=…`. Guards:
  - Entering `manufactured_material`: blocked if the material is a component in any `manufactured_material_boms`; caller must supply `defaultMmSourcingType`; on success sets `product_standard_boms.mm_sourcing_type` for all lines with this `material_code`
  - Leaving `manufactured_material`: blocked if the material has its own MM BOM components (user must delete them first); if used in product standard BOMs, requires `confirmed: true` and clears those lines' `mm_sourcing_type` to null; also clears `market_manufacturing_cost` / `set_at` / `set_by`
  - Among non-manufactured types (`raw_materials` / `spare_parts` / `tools_and_equipment` / `supplied_products`): plain type update
- `materials.deleted_at` / `deleted_by` (`@APP_CHECKED`) — omit from create/update DTOs; both null or both set (DB-checked). Soft delete via `DELETE /materials/:code` (`delete_material`, `permanent` omitted/false) sets both from the request user and leaves all linking documents untouched; refused if already deleted. Hard delete (`permanent: true`) removes only the `materials` row and is refused (409) when any link exists (unit conversions, MM BOM as parent or component, product standard BOMs, purchase requisition/order lines, inventory transaction items, legacy issue permit items, maintenance order materials, outsourcing order items, RFQ lines, supplier quotation items). Preview via `GET /materials/:code/delete-impact`. Body requires `confirmationCode` matching the material code. No cascade; FKs stay `ON DELETE NO ACTION`. Soft-deleted `title` / `legacy_code` stay unique until a hard delete frees them. List soft-deleted materials via `GET /materials/deleted` (`read_deleted_materials`). Restore via `PATCH /materials/:code/restore` (`restore_material`) clears both `deleted_at` and `deleted_by`; refused if the material is not deleted (or does not exist). **Maintenance:** usage groups are hardcoded in `MaterialsService.collectDeleteImpact` (not discovered from Postgres); when adding/removing/renaming a material FK, update that helper and the erp-app group key/labels in the same change (see AGENTS.md → Material delete impact).
- Merge duplicates via `GET /materials/:code/merge-preview?removeCode=…` and `POST /materials/:code/merge` (`merge_materials`). The URL `:code` is the kept material (must be live); `removeCode` is merged into it then hard-deleted (may be soft-deleted). Guards (returned as preview blockers; merge re-checks inside a transaction and 409s if any remain): different codes; both exist; kept not soft-deleted; matching `material_type`; base-unit conversion factor available when units differ (kept conversion for removed base, or inverse of removed conversion for kept base); no conversion-factor mismatches on shared alternate units; every entered unit on removed-material lines must be recognized on the kept material after the conversion plan; no unique-constraint collisions (same parent already references both materials — purchase orders, requisitions, RFQs, maintenance/outsourcing orders, product/MM BOMs, including MM self-reference). Writes (audited): fill null BOM selected units with the removed base; drop/repoint/add unit conversions; repoint every material FK from remove → keep (RFQ / supplier quotation / MPO lines updated together for composite FKs); merge cached kept figures (quantity / unit price weighted; opening likewise when either side has opening; minimum stock prefers kept else converts removed; market price/cost prefer kept else convert removed); hard-delete the removed `materials` row; abort if any reference to remove remains. Body requires `confirmationCode` matching `removeCode`. Line quantities/prices stay in their entered unit. **Maintenance:** merge reference lists are hardcoded in `MaterialMergeService` (not discovered from Postgres); update that service in the same change (see AGENTS.md → Material merge service).
- `material_unit_conversions.unit` — must differ from the material's base `unit_of_measurement` (`@APP_CHECKED`); unique per `(material_code, unit)`; immutable after create (`POST /materials/:code/units`, `add_material_unit_conversion`). `conversion_factor_to_base` is updated via `PATCH /materials/:code/units/:id` (`update_material_unit_conversion`); a factor change applies immediately to live base-unit calculations on existing entered-unit lines
- Quantity-entry line items (BOMs, requisitions, legacy issue permits, material purchase order/receipt items, inventory transaction items, maintenance order materials, outsourcing order/receipt items) store `quantity` in `unit_of_measurement_selected` as entered by the user; conversion to base unit happens only at calculation/display time (costing, aggregation, inventory sync, order-vs-receipt quantity caps)

### Supplier addresses

- `supplier_addresses.city_id` — required when `country_id = EGYPT_COUNTRY_ID`; must be omitted (null) for other countries
- At most one default address per supplier (`supplier_addresses_one_default`); setting a new default clears the previous one in `addAddress` and `setDefaultAddress`

### Contact persons

- At most one primary contact per customer (`customer_contact_persons_one_primary`) and per supplier (`supplier_contact_persons_one_primary`); setting a new primary clears the previous one in `addContactPerson` and `setPrimaryContactPerson`

### Supplier advance payment certificates

Egyptian Tax Authority notices for the advance-payment system (نظام الدفعات المقدمة). Stored under the supplier; optional scan/PDF under `uploads/supplier-advance-payment-certificates/`.

- `valid_from` / `valid_to` are calendar dates (inclusive). DB enforces `valid_from <= valid_to`.
- Overlapping validity ranges for the same supplier are rejected in the service (409). Status (active / upcoming / expired) is derived in the UI from today's date — no status column.
- Optional attachment: `filename` and `original_filename` are a null pair (`sapc_filename_pair`). Create/update may omit the file; update without a new file keeps the existing attachment. Update may clear the attachment via `removeFile=true` (multipart), or replace it with a new upload. Multer original names are re-decoded from Latin-1 when needed so Arabic filenames store correctly.
- Blacklisted suppliers: certificate writes rejected (same as addresses / contacts).

---

## Workflow guards

### Inquiry → preview → offer → contract review

- Contract review from offer only if `offers.status = 'accepted'`; cannot downgrade accepted offer while a contract review references it
- Normal contract review create requires `inquiry_id`. Legacy contract reviews omit `inquiry_id`, and then `preview_id` and `offer_id` must be null (DB-checked via `contracts_null_inquiry_no_preview_offer`)
- Enforce inquiry/offer status transitions in service
- `offer_negotiations` — append-only log; `offers.discount_pct` = currently agreed (updated on accept, not auto-synced from last row)
- Company negotiation rows capped by role; reject rounds when offer is accepted/rejected/cancelled

### Status from timestamps (derive in API)

| Entity                                                                                       | Active                           | Completed                 | Cancelled           |
| -------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------- | ------------------- |
| `contracts`                                                                                  | no `completed_at`/`cancelled_at` | `completed_at`            | `cancelled_at`      |
| `contract_items`                                                                             | no `cancelled_at`                | —                         | `cancelled_at`      |
| `product_units`                                                                              | no `cancelled_at`                | —                         | `cancelled_at`      |
| `previews`, `deliveries`, `installations`, `trips`, `maintenance_orders`                     | scheduled, not done/cancelled    | `completed_at` (trips: —) | `cancelled_at`      |
| `material_purchase_orders`, `product_purchase_orders`, `outsourcing_orders`                  | open                             | `completed_at`            | `cancelled_at`      |
| `material_purchase_requisitions`                                                             | pending (see below)              | approved (see below)      | any gate `rejected` |
| Receipts (`material_purchase_receipts`, `product_purchase_receipts`, `outsourcing_receipts`) | —                                | `received_at`             | —                   |

Mutually exclusive `completed_at` and `cancelled_at` where both exist. For requisitions, derive status as: `rejected` (any gate `decision = 'rejected'`) → `approved` (all three gates `approved`) → else `pending`. Remaining ordered qty per line is `quantity_requested − SUM(quantity_allocated)` in the line's `unit_of_measurement_selected` (not cached).

Requests for quotation: `open` when `closed_at` and `cancelled_at` are null; `closed` when `closed_at` is set; `cancelled` when `cancelled_at` is set. Supplier quotations have no status. Being chosen on an MPO is `material_purchase_order_items.supplier_quotation_item_id`.

---

## Contract review lifecycle

Lines are **immutable** — amend via append, cancel, or replace; never hard-delete.

| Change                     | Operation                                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| New line                   | **Append** — insert item, create units, recalc total                                                                  |
| Remove line                | **Cancel item** — cancel item + units + plan items, recalc total                                                      |
| Qty/price/dimension change | **Replace** — new item with `previous_version_id`, cancel old, apply unit delta, recalc total                         |
| Whole order                | **Cancel contract review** — cancel header + cascade items, recalc total; optionally cancel units and open plan items |

**Replace quantity delta:** ↑ create units on new item; ↓ cancel excess active units on old item; unchanged qty still gets fresh units on new item (old units stay on cancelled row for history).

**Cascade audit:** `cancelled_by` / `cancellation_reason` on contract review or direct item cancel only — not on cascaded items, units, or plan items.

**DTOs:** omit `previous_version_id`, `cancelled_at`, `cancelled_by`, `cancellation_reason`, `created_by` on contract item updates; omit contract review cancel fields from generic updates.

**Version chain:** walk `previous_version_id` forward for history; `WHERE previous_version_id = ?` for successors.

**Active lines:** `contract_id = ? AND cancelled_at IS NULL`.
