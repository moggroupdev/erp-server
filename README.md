# MOG ERP

A manufacturing ERP system built for a commercial kitchen equipment company. It connects every stage of a project—from the first customer contact through production, procurement, delivery, and installation—on one centralized platform.

> **Note:** The system is actively under development. Core business areas are defined, but coverage is not yet complete across all departments and workflows.

---

## Purpose

Commercial kitchen equipment projects are rarely simple transactions. Each order may involve site-specific measurements, custom fabrication, multi-stage manufacturing, material procurement, and on-site installation. MOG ERP is designed to coordinate these moving parts so that sales, engineering, production, warehouse, purchasing, logistics, and installation teams work from the same source of truth.

---

## What the System Manages

### Customers & Sales Pipeline

- Customer records with classification (restaurant, hotel, tourist village, hospital, residential, and similar), optional website, tax number, and commercial registration, structured delivery addresses (country, governorate, and city), contact persons, a blacklist timestamp when a customer is blocked, and merge of duplicate customers (repoint all usage to the kept customer, fill empty identity/profile fields, then hard-delete the duplicate)
- Product inquiries listing requested equipment and quantities, progressing through preview scheduling, site visit, quotation, and acceptance or rejection
- Site previews: scheduled visits with assigned staff, per-item measurements, and technical notes
- Sales offers (quotations) with line pricing, validity period, status, and optional blanket discount negotiation (round log before acceptance)
- Contract reviews, the confirmed order, preserving the trail from inquiry through preview and offer, along with delivery address, expected delivery time, and work-order start date. Legacy contract reviews are entered without that trail and may omit the delivery address when fulfillment is at the factory; they keep the paper contract review number and work order number
- Contract review BOQ: an on-demand, unsaved total of the materials needed for chosen product lines and quantities, computed from the current ready BOMs

### Products & Engineering

- Product catalog organized by category; each product is either manufactured in-house or imported from a supplier
- Product category trees (main and sub) can be created, updated, and deleted in the app
- Multiple dimension variants per product (either length & depth, or diameter, plus height - always in cm), with one marked as default; estimated production time and a pricing factor (multiplier on standard BOM cost) are set at the product level
- Customer-specific sizes are added as new rows in `product_dimensions` and get their own standard material recipe prepared when needed by the Technical Office
- Individual product units created for each contract review line, each with its own serial number

### Manufacturing

- One living production plan per production sub-department, with contract batches, manufactured product units, and manufactured-material lines
- Per-product production routing: each manufactured product defines an ordered sequence of production departments (cutting, bending, turning, refrigeration, electricity, gas, injection, sheet metal, blacksmithing, kitchens, punch, paints, finishing, external installations, and others) with completion-percentage weights that sum to 100%
- Production department managers and deputy managers assigned per work-center (enum-identified; labels are a frontend concern)
- Work broken down per product unit on each department plan. Completion is tracked per unit; production routes are not linked to plan completion in this phase. Completing or cancelling a unit on a batch is a dedicated confirmed action and stores who did it
- Manufactured-material quantities planned on the same contract batch as the units. Completing or cancelling a material line is a dedicated confirmed action and stores who did it. Completing a line records the planned quantity as completed. Partial completed quantity is entered when the batch is carried over
- Unit and material line notes are updated from a dedicated action with its own permission
- Unfinished unit or material work can be carried over to a later batch; the previous row stays for history and stores who carried it over. The new batch stores the batch it was carried over from
- Progress notes and completion tracking per unit on the department plan. Completed, cancelled, and carried-over plan rows store who closed them when the close came from a production-plan write
- Product-unit `production_finished_at` is set when the last open department plan item for that unit is completed; legacy contract reviews may also set it

### Inventory & Warehouse

- Raw materials, spare parts, tools and equipment, supplied products, and manufactured materials with stock levels and minimum thresholds; materials can be soft-deleted (hidden from active lists), viewed and restored from the deleted list, permanently deleted only when nothing references them, or merged when a duplicate was defined twice (repoint all usage to the kept material, merge cached stock/price figures, then hard-delete the duplicate). **Temporary:** supplied products are stocked as materials by administrative decision; their natural home is imported products (`products.source_type = imported`) with product purchasing and serial tracking. **Unplanned:** tools and equipment may later need a custody / asset lifecycle separate from ordinary inventory (possibly their own table); no design yet
- Material category trees (main and sub) can be created, updated, and deleted in the app
- Manufactured materials have their own bill of materials (BOM) listing the component materials required to produce them; components may themselves be manufactured materials
- Manufactured materials can store a manually set market manufacturing cost (outsourcing fee in the material's base unit), used on product BOM costing as a fallback when no last outsourcing order cost exists for an externally manufactured line
- Inventory movements: receipts from purchase inspection or outsourcing returns, issues to production, maintenance, or outsourcing suppliers, and returns
- Material issues linked to the production work, maintenance order material lines, or outsourcing order lines consuming them
- Legacy issue permits (staging): list and print line items that have non-empty notes, and list and print permits that contain at least one empty (no-material) line; both filterable by permit date range, type, production department, SST / cancelled flags, customer, and creator

### Procurement

- Approved suppliers with contact details, optional website, tax number, and commercial registration, material classification (aluminum, stainless steel, sheet steel, and similar), addresses, contact persons, optional Egyptian Tax Authority advance-payment certificates (نظام الدفعات المقدمة) with validity dates and optional scan/PDF, and a blacklist timestamp when a supplier is blocked
- Material purchase requisitions (طلبات الشراء): warehouse requests materials for a production department; parallel approvals from planning, inventory control, and manager (each gate records yes/no with reason and timestamp); after full approval, purchasing may create MPOs that allocate quantity from one or more requisition lines (partial fulfillment across MPOs allowed; MPOs may still be created without a requisition)
- Material purchasing: purchase orders, goods receipt (partial receipts supported), quality inspection with accepted and rejected quantities, and optional stock intake via an inventory transaction (`transaction_type = 'receipt'`, linked to the materials receipt); requisition lines may optionally be attributed to the contract review line(s) driving the demand, and purchase lines inherit that attribution through their requisition allocations. An order can be updated within one day of creation (delivery, notes, lines, requisition allocations, and payment terms; the supplier stays fixed) until it is cancelled, completed, or has a receipt or supplier invoice. Separately, a permissioned single-line correction can rewrite one order line after receipt or invoice (and sync its linked receipt and inventory lines) without changing stored supplier invoice totals or stamping `updated_at`. It recomputes `completed_at` only when the request sets `updateCompletedAt`. `updated_at` stays null until that first update, then records the time of each later update. An order can record delivery location and period, and payment slices (a percentage of the order, a fixed amount, or a single remainder) that together cover the full amount. Stock quantity / unit-price sync from those inventory receipts is deferred until issue posting exists.
- Supplier invoices: tax/e-invoice documents linked to exactly one of a material purchase order, product purchase order, or outsourcing order; one order may have multiple invoices over time; invoices can be created from an uploaded ETA PDF on a material purchase order (parsed in the app, confirmed by the user, then saved with the PDF), or seeded and later given a PDF via attach/replace (same parse-and-confirm flow, which also overwrites invoice number, date, and totals from the PDF)
- Product purchasing: orders and receipts for imported equipment tied to contract review lines, registering each received unit with supplier serial numbers where applicable
- Quotation request emails sent to suppliers when sourcing materials
- Requests for quotation (`RFQ-`): an RFQ lists materials and quantities with no requisition. It stays open until it is closed or cancelled. Each supplier has one quotation row on that RFQ. A material purchase order line may point at a quotation item from that supplier, including items from more than one RFQ, or at no quotation. Separate from quotation-request emails. Comparison is calculated later and is not stored

### Outsourcing

- External manufacturing of manufactured materials: send component materials from stock to a supplier, pay a manufacturing fee, and receive the finished manufactured material back into inventory
- Outsourcing orders track the agreed manufactured material quantities and unit manufacturing costs
- Materials are issued from stock to the supplier via inventory transactions linked to the outsourcing order (quantities suggested from the manufactured material BOM, adjustable before confirm); multiple partial issues per order are supported
- Outsourcing receipts inspect and accept/reject returned manufactured materials; accepted quantities enter stock via inventory transactions; multiple partial receipts per order are supported

### Delivery & Installation

- Each delivery and installation belongs to one contract review; the site address is the contract review's `delivery_address_id` when set (not stored on the task). A null address means fulfillment at the factory on ERP-native contract reviews; legacy contract reviews never record a delivery location
- Trips group deliveries, installations, and maintenance orders that travel together on the same vehicle across multiple addresses
- Installation scheduling and assignment for on-site commissioning
- Customer receptions: formal handover tied to one contract review when the customer receives product units and/or material quantities (factory pickup, after delivery, or after installation)
- Customer returns: voucher that reverses a reception handover for product units and/or material quantities; the original reception stays, remaining-to-receive goes back up, and the same serial or quantity can be handed over again
- Contract review completion when the project is finished or cancelled

### Maintenance & Service Contracts

- Service agreements: recurring maintenance contracts per customer address (monthly, quarterly, semi-annual, or annual intervals)
- Maintenance orders: in-warranty, out-of-warranty, or service-contract work on one or more product units; performed on-site at the customer or in-factory
- Materials of any type (spare parts, raw materials, tools and equipment, supplied products, manufactured materials) consumed during maintenance with selling-price snapshots; customer is billed for them except in-warranty work not caused by misuse

### Organization & Access

- User accounts with role-based permissions
- Logged-in users can view their own profile and change their password (no other self-service field updates)
- Department hierarchy for org-chart departments (Administration, HR, Finance, Production, and others) with optional parent-child structure and department managers
- Production staff belong to the Production org-chart department and are additionally assigned to one of fixed production departments (work-centers)

---

## End-to-End Business Process

The following describes how a typical project moves through the company, from first contact to completion.

### Sales and Discovery

A project begins when a customer reaches out requesting equipment and pricing. The company opens an inquiry and records the products, materials, and/or supplied products and quantities the customer is interested in. On the sales UI these appear as three line kinds; in the database product lines use `item_type = product`, while material and supplied-product lines both use `item_type = material` (supplied products are `materials` with `material_type = supplied_products`).

When a site visit is needed, the Preview Team schedules a preview, assigns staff, and visits the customer's location. They take measurements, assess installation constraints, and capture technical requirements — typically one preview line per inquiry product, copied at scheduling time as a standalone snapshot (same pattern as offer and contract review lines). When multiple site visits travel on the same vehicle, they can be grouped into a trip.

With preview findings in hand, the Sales Team prepares a quotation — an offer with line-level pricing and a validity period — and sends it to the customer. Offer lines may be products, materials, or supplied products (previews stay product-only). If the customer counters on price, sales records negotiation rounds (blanket discount) until terms are agreed. If the customer accepts, a contract review is created. This is the confirmed order: it carries the agreed product, material, and supplied-product lines, prices, delivery address, and expected delivery time, and it remains linked to the original inquiry, preview, and offer for full traceability. When production or fulfillment work begins, the contract review's work-order start date (`started_at`) is recorded. Legacy contract reviews already in the paper system are recorded directly, without an inquiry, preview, or offer, and may have no customer delivery address when the order is fulfilled at the factory.

### Order Breakdown

Once a contract review is in place, the company breaks each active **product** line into individual product units — one serial-numbered physical item per unit ordered. **Material** and **supplied product** lines stay as quantities with a selected unit of measure and never create product units; both are fulfilled from warehouse stock. Contract review lines are immutable once written: adding a line, removing one, or changing quantity, dimension variant, material, price, or product cancels the existing line (preserving who cancelled it and why) and, when the change is an amendment rather than a removal, creates a replacement line linked back via `previous_version_id`. From this point, manufactured and imported products follow different paths through the company; sold materials and supplied products are fulfilled from stock.

### Engineering and Manufacturing

For items built in-house, the Technical Office prepares the standard BOMs for each dimension variant. Actual material costs are tracked through inventory transactions when materials are issued from the warehouse to the production floor.

Production then keeps one living plan per production department. Under that plan, each contract review can be split into delivery batches. Each batch lists the manufactured product units and manufactured-material lines from that contract. Progress is tracked per unit and material line on the department plan. Unfinished work can be carried over to a later batch. A unit is marked produced manually. Manager and deputy manager are assigned per production department work-center.

### Materials and Warehouse

Before and during production, the Warehouse checks whether the required raw materials and manufactured materials are in stock. When stock is short, warehouse staff raise a material purchase requisition for the relevant production department. Planning, the purchasing manager, and the manager approve in parallel. Once fully approved, Purchasing may raise one or more material purchase orders with approved suppliers, allocating ordered quantities from the requisition line(s) — leftover quantity stays open until covered. An order can record where and when the goods are delivered, and payment slices — a percentage of the order, a fixed amount, or a single remainder — that together cover the full amount. Upon arrival, materials are inspected; accepted quantities are received into inventory, while rejected quantities are recorded separately.

When a manufactured material is manufactured externally, Purchasing (or Operations) raises an outsourcing order with a supplier. Component materials are issued from stock to the supplier based on the manufactured material's BOM (quantities suggested from the BOM, adjustable before confirm). When the supplier returns the finished manufactured material, it is inspected and accepted quantities are received into inventory; the manufacturing fee is tracked on the outsourcing order. Product BOM costing uses that last outsourcing fee, and can fall back to a manually set market manufacturing cost when no outsourcing history exists.

Materials are then issued from the warehouse to the production floor, linked to the specific production work consuming them.

When a contract review sells materials as lines (not as BOM components), the warehouse issues stock against the **contract** itself (`inventory_transactions.contract_id`). Issue is independent of delivery: delivery material quantities are capped by net issued minus quantity already on non-cancelled deliveries. Returns against the same contract reduce net issued but cannot go below quantity already committed to deliveries.

### Sourcing Imported Products

For catalog items sourced from outside suppliers rather than built in-house, Purchasing places product purchase orders tied to the relevant **product** contract review lines. When goods arrive, each unit is received and registered — including the supplier's serial number where applicable — and linked back to the contract review. **Temporary exception:** supplied products sold as contract lines are currently `materials` (`material_type = supplied_products`) and use material purchasing / stock issue instead of this product path; that is not the long-term model (see `src/database/docs/application-logic.md` → Materials).

### Delivery, Installation, and Completion

Whether a unit was manufactured internally or received from a supplier, it eventually moves toward the customer. Each delivery and installation is tied to one contract review; the visit address comes from that contract review's delivery address when one is set, and is the factory when it is not. A delivery may include product units and material quantities (`delivery_material_items`) for the same contract. When multiple tasks travel on the same vehicle, they are grouped into a trip — a preview, delivery, installation, or maintenance visit to different addresses can share one trip.

Customer reception is recorded separately when the customer physically receives units and material quantities — at the factory, after delivery, or after installation. Product units go on `customer_reception_items`. Material quantities go on `customer_reception_material_items`. When every product unit is received, every material line is fully delivered, and the project is accepted, the contract review is marked complete.

If the customer later returns some of those goods, a customer return voucher records the reverse handover against the original reception lines. The reception history stays. Returned units and quantities are no longer with the customer, remaining-to-receive and remaining-to-deliver go back up, and the same serial or material quantity can be delivered and received again. A return on a completed contract review reopens it. Stock is not changed by the return voucher.

### After-Sales Maintenance

Once equipment is in the field, the company services it under three arrangements: in-warranty repair, out-of-warranty paid service, or a recurring service contract tied to a customer address. Maintenance orders may cover multiple units in one visit, performed on-site or with the product brought into the factory. Materials issued from inventory for the job are recorded with a price snapshot; whether the customer is charged is set per line.

---

## Current Scope

The data model covers the full project lifecycle described above — from customer inquiry through contract review, manufacturing or import, delivery, installation, completion, and after-sales maintenance. Production-plan tables hold one living header per production sub-department, contract batches, unit rows with completion, cancel, and carry-over timestamps and actors, and manufactured-material lines with completed, cancelled, and carried-over quantities. A batch created by carry-over stores the source batch id. The department board API and `/production/plans` UI cover batches filtered by status and planned delivery date with completed-over-total progress, printing the selected department board, separate current-action / delivery-date / notes updates, unit complete and cancel, material completed and cancelled quantity, item notes, carry-over, and batch cancel. Inquiry, offer, and contract lines may be products or materials (`item_type`); the app classifies material lines further into warehouse materials vs supplied products by `materials.material_type`. Preview lines stay product-only. Deliveries support material quantity lines, and inventory transactions may source issues/returns from a contract. Contract review list and detail reads are available, including a dedicated list of the contract reviews whose active lines include a given product (with that line's dimension) or material. Legacy contract reviews can be created and updated in place (including mixed product, material, and supplied-product lines). A single active line on an open legacy contract review can also be updated from the detail page; that path may change the product and dimension even when units are already used, as long as the replacement product keeps the same source type. An open contract review can be cancelled: the header and active lines are marked cancelled, and the requester may also cancel the review's product units, open production-plan unit rows, and remaining production-plan material quantities; receptions, deliveries, purchasing, and stock documents stay in place. Customer reception list/detail reads and create/update writes are available (product units and material quantities on each handover; paper `legacy_number` required on create; material remaining capped by net contract line quantity until delivery/issue write APIs exist). Customer return list/detail reads and create/update writes are available (each line names its parent reception line; remaining received quantities are net of returns; returns do not change warehouse stock). Product unit (equipment) list/detail reads are available with derived state and warranty status (warranty end = start + 1 year); production, delivery, installation and purchase-receipt timestamps are not exposed until their modules exist. Contract issue/return and delivery material write APIs are not built yet. **Temporary:** legacy create currently allows missing line prices (null contract total) and does not record a delivery location, so incomplete paper contract reviews can be entered; this is not the ERP-native model. **Temporary:** legacy receipt permits reverse-enter a completed material purchase order, receipts, inventory addition permits, and the supplier invoice from an invoice PDF plus one or more addition-permit blocks (no requisition or RFQ). Cutover to the native purchasing path (requisition → approve → MPO with allocations → receipt → invoice) marks historical requisitions with `is_pre_go_live` via `npm run mark:pre-go-live-requisitions` so they stay read-only and out of live demand while remaining visible in list/detail and requisition history. Material and product category trees can be maintained in the app. Application APIs and user-facing workflows are still being built on top of this foundation; not every step is yet available in the software.

Purchasing reports currently cover spending summary, material price history, purchasing by category / subcategory / supplier, supplier comparison (side-by-side prices and potential savings on mutual materials), invoice total variance, purchase requisition follow-up (including a multi-sheet Excel download by production department for a date range), material requisition history (all MPReq lines for one material over time), price outliers (purchase-order lines whose unit price diverges sharply from nearby purchases of the same material), and average price gaps (stored `materials.unit_price` vs quantity-weighted purchase price). Inventory reports currently cover inventory summary, category stats, current quantities (on-hand quantity of every material from opening stock plus inventory transactions), material stock card (movement ledger and running balance for one material), current quantities (legacy permits) and material stock card (legacy permits) (the same two reports with non-cancelled legacy issue permit lines counted as additional issues), material legacy issue permit history (all issue-permit lines for one material over time), and legacy issue permit summary (permit-wide volume, breakdowns by type / department / maintenance type / month, top materials / customers / creators, data-quality gaps, and recent header and line notes). Accounting reports currently cover supplier invoices for one supplier (invoice field detail, money totals, order-type breakdown, and issue-date trend across material, product, and outsourcing links). Production reports currently cover product BOM follow-up (status stats, category breakdown with product and dimension counts, and a filterable full list of manufactured product dimensions with active line coverage; discontinued BOM lines are excluded). Sales reports currently cover a contract reviews summary (status and money totals, monthly trend, origin, line-kind breakdown, top customers / products / materials, and related fulfillment stats for a created-date range), an item sales listing (product category/subcategory totals, uncapped MOG products grouped by category, supplied products, and materials and spare parts from active contract-review lines), a product sales history (active contract-review lines and totals for one selected MOG product), a customer sales report (status and money totals, monthly trend, line-kind breakdown, the contract reviews list, and products, supplied products, and materials bought by one selected customer for a created-date range), and a contract review follow-up matrix (one row per contract review with ordered quantities by product main category, supplied-product subcategory, and warehouse material main category, plus group and grand received quantities from customer receptions).
