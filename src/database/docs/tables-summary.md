# Database tables

Overview of all schema tables: primary key type, soft-delete / cancellation behavior, audit columns, and human-readable code support.

## Human-readable codes

Auto-generated on `INSERT` when `code` is null (see [`triggers.sql`](../sql/triggers.sql)).

**Format:** `{PREFIX}-{8-digit sequence}` — e.g. `CR-00000042`, `USR-00000001`

- Prefix is a short uppercase token.
- Sequence is zero-padded to 8 digits per table.
- `code` is unique and immutable after creation — omit from create DTOs; never include in update DTOs.

### Adding a new coded entity

1. Add `code: text('code').unique().notNull()` with a `// Format: XXX-00000001` comment in the schema.
2. Add sequence + `BEFORE INSERT` trigger in `triggers.sql`.
3. Add the prefix to the **Code** column for that table below.

## Tables

| Table                                             | Primary key | Code  | Deleting                                               | createdAt | createdBy                      |
| ------------------------------------------------- | ----------- | ----- | ------------------------------------------------------ | --------- | ------------------------------ |
| users                                             | uuid        | USR   | deletedAt field                                        | YES       | YES (NULLABLE)                 |
| roles                                             | uuid        | —     | Hard delete when unused                                | YES       | YES (NOT NULL)                 |
| permissions                                       | composite   | —     | With role hard delete                                  | NO        | NO                             |
| departments                                       | uuid        | —     | NO                                                     | NO        | NO                             |
| countries                                         | uuid        | —     | NO                                                     | NO        | NO                             |
| governorates                                      | uuid        | —     | NO                                                     | NO        | NO                             |
| cities                                            | uuid        | —     | NO                                                     | NO        | NO                             |
| customers                                         | uuid        | CUS   | blacklistedAt field                                    | YES       | YES (NOT NULL)                 |
| customer_addresses                                | uuid        | —     | NO                                                     | NO        | NO                             |
| customer_contact_persons                          | uuid        | —     | NO                                                     | NO        | NO                             |
| suppliers                                         | uuid        | SUP   | blacklistedAt field                                    | YES       | YES (NOT NULL)                 |
| supplier_addresses                                | uuid        | —     | NO                                                     | NO        | NO                             |
| supplier_contact_persons                          | uuid        | —     | NO                                                     | NO        | NO                             |
| supplier_advance_payment_certificates             | uuid        | —     | Hard delete                                            | YES       | YES (NOT NULL)                 |
| material_category_mains                           | uuid        | —     | NO                                                     | NO        | NO                             |
| material_category_subs                            | uuid        | —     | NO                                                     | NO        | NO                             |
| product_category_mains                            | uuid        | —     | NO                                                     | NO        | NO                             |
| product_category_subs                             | uuid        | —     | NO                                                     | NO        | NO                             |
| products                                          | text        | —     | deletedAt field                                        | YES       | YES (NOT NULL)                 |
| product_production_routes                         | uuid        | —     | NO                                                     | NO        | NO                             |
| product_dimensions                                | uuid        | —     | NO                                                     | YES       | YES (NOT NULL)                 |
| product_dimension_drawings                        | uuid        | —     | Hard delete (removed with its dimension)               | YES       | YES (NOT NULL)                 |
| product_standard_boms                             | uuid        | —     | NO                                                     | YES       | YES (NOT NULL)                 |
| materials                                         | text        | —     | deletedAt + deletedBy                                  | YES       | YES (NOT NULL)                 |
| material_unit_conversions                         | uuid        | —     | NO                                                     | YES       | YES (NOT NULL)                 |
| manufactured_material_boms                        | uuid        | —     | NO                                                     | YES       | YES (NOT NULL)                 |
| inquiries                                         | uuid        | —     | cancelled status                                       | YES       | YES (NOT NULL)                 |
| inquiry_items                                     | uuid        | —     | NO                                                     | NO        | NO                             |
| previews                                          | uuid        | —     | cancelledAt field                                      | YES       | YES (NOT NULL)                 |
| preview_items                                     | uuid        | —     | NO                                                     | NO        | NO                             |
| offers                                            | uuid        | —     | cancelled status                                       | YES       | YES (NOT NULL)                 |
| offer_items                                       | uuid        | —     | NO                                                     | NO        | NO                             |
| offer_negotiations                                | uuid        | —     | NO                                                     | YES       | YES (NOT NULL)                 |
| contracts                                         | uuid        | CR    | cancelledAt field                                      | YES       | YES (NOT NULL)                 |
| contract_items                                    | uuid        | —     | NO                                                     | NO        | NO                             |
| material_purchase_requisitions                    | uuid        | MPReq | derived (any gate rejected)                            | YES       | YES (NOT NULL)                 |
| material_purchase_requisition_items               | uuid        | —     | NO                                                     | NO        | NO                             |
| material_purchase_requisition_item_contract_items | uuid        | —     | NO                                                     | NO        | NO                             |
| request_for_quotations                            | uuid        | RFQ   | cancelledAt field                                      | YES       | YES (NOT NULL)                 |
| request_for_quotation_items                       | uuid        | —     | NO                                                     | NO        | NO                             |
| supplier_quotations                               | uuid        | —     | NO                                                     | YES       | YES (NOT NULL)                 |
| supplier_quotation_items                          | uuid        | —     | NO                                                     | NO        | NO                             |
| material_purchase_orders                          | uuid        | MPO   | cancelledAt field                                      | YES       | YES (NOT NULL)                 |
| material_purchase_order_items                     | uuid        | —     | NO                                                     | NO        | NO                             |
| material_purchase_order_payment_terms             | uuid        | —     | NO                                                     | NO        | NO                             |
| material_purchase_order_item_requisition_items    | uuid        | —     | NO                                                     | NO        | NO                             |
| material_purchase_receipts                        | uuid        | MPR   | NO                                                     | YES       | YES (NOT NULL)                 |
| material_purchase_receipt_items                   | uuid        | —     | NO                                                     | NO        | NO                             |
| supplier_invoices                                 | uuid        | —     | NO                                                     | YES       | YES (NOT NULL)                 |
| outsourcing_orders                                | uuid        | OSO   | cancelledAt field                                      | YES       | YES (NOT NULL)                 |
| outsourcing_order_items                           | uuid        | —     | NO                                                     | NO        | NO                             |
| outsourcing_receipts                              | uuid        | OSR   | NO                                                     | YES       | YES (NOT NULL)                 |
| outsourcing_receipt_items                         | uuid        | —     | NO                                                     | NO        | NO                             |
| supplier_quotation_emails                         | uuid        | —     | NO                                                     | YES       | YES (NOT NULL)                 |
| deliveries                                        | uuid        | DEL   | cancelledAt field                                      | YES       | YES (NOT NULL)                 |
| delivery_items                                    | uuid        | —     | NO                                                     | NO        | NO                             |
| delivery_material_items                           | uuid        | —     | NO                                                     | NO        | NO                             |
| trips                                             | uuid        | TRP   | cancelledAt field                                      | YES       | YES (NOT NULL)                 |
| installations                                     | uuid        | INS   | cancelledAt field                                      | YES       | YES (NOT NULL)                 |
| installation_items                                | uuid        | —     | NO                                                     | NO        | NO                             |
| customer_receptions                               | uuid        | REC   | NO                                                     | YES       | YES (NOT NULL)                 |
| customer_reception_items                          | uuid        | —     | NO                                                     | NO        | NO                             |
| customer_reception_material_items                 | uuid        | —     | NO                                                     | NO        | NO                             |
| customer_returns                                  | uuid        | RET   | NO                                                     | YES       | YES (NOT NULL)                 |
| customer_return_items                             | uuid        | —     | NO                                                     | NO        | NO                             |
| customer_return_material_items                    | uuid        | —     | NO                                                     | NO        | NO                             |
| service_agreements                                | uuid        | SVC   | NO                                                     | YES       | YES (NOT NULL)                 |
| maintenance_orders                                | uuid        | MNT   | cancelledAt field                                      | YES       | YES (NOT NULL)                 |
| maintenance_order_items                           | uuid        | —     | NO                                                     | NO        | NO                             |
| maintenance_order_materials                       | uuid        | —     | NO                                                     | NO        | NO                             |
| production_plans                                  | uuid        | PPL   | NO                                                     | YES       | YES (NOT NULL)                 |
| production_sub_department_managers                | enum        | —     | NO                                                     | NO        | NO                             |
| production_plan_batches                           | uuid        | —     | cancelledAt field                                      | YES       | YES (NOT NULL)                 |
| production_plan_items                             | uuid        | —     | cancelledAt field                                      | NO        | NO                             |
| production_plan_material_items                    | uuid        | —     | NO                                                     | NO        | NO                             |
| production_plan_item_notes                        | uuid        | —     | NO                                                     | YES       | YES (NOT NULL)                 |
| inventory_transactions                            | uuid        | IVT   | NO                                                     | YES       | YES (NOT NULL)                 |
| inventory_transaction_items                       | uuid        | —     | NO                                                     | NO        | NO                             |
| legacy_issue_permits                              | uuid        | —     | isCancelled / isSst / cancellationReason / cancelledBy | YES       | YES (NOT NULL)                 |
| legacy_issue_permit_items                         | uuid        | —     | NO                                                     | NO        | NO                             |
| login_history                                     | uuid        | —     | NO                                                     | YES       | NO                             |
| audit_logs                                        | uuid        | —     | NO (append-only)                                       | YES       | NO (`operation_name` nullable) |
| product_units                                     | uuid        | —     | NO                                                     | YES       | YES (NOT NULL)                 |
| product_purchase_orders                           | uuid        | PPO   | cancelledAt field                                      | YES       | YES (NOT NULL)                 |
| product_purchase_order_items                      | uuid        | —     | NO                                                     | NO        | NO                             |
| product_purchase_receipts                         | uuid        | PPR   | NO                                                     | YES       | YES (NOT NULL)                 |
| product_purchase_receipt_items                    | uuid        | —     | NO                                                     | NO        | NO                             |
