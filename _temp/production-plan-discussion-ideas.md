# Production plan discussion ideas

Notes from the 24 Dec 2026 design session. The goal was a production-plan cycle for production departments, using the current ERP schema and the Excel boards in `erp-server/_temp`. Implementation in this session was database-only.

## Starting question

The factory needs a high-priority cycle for department production plans. The open choice was:

- Put this cycle into the existing `production-plans.ts` model, or
- Keep the `_temp` Excel boards in a separate temporary / legacy module.

The first instruction was discuss-first: study the sheets and schema, then recommend.

## Source files

Department boards in `_temp`:

- `خطة تحميل سمكرة ساخن.xlsx` (`sheet_metal_hot`)
- `خطة_سمكرة_بارد_بالنموذج.xlsx` (`sheet_metal_cold`)
- `خطة تحميل سمكرة متعادل.xlsx` (`sheet_metal_neutral`)
- `خطة تحميل المنزلى.xlsx` (`kitchens`)
- `خطة_أسبوعية_المنزلى.xlsx` (kitchens weekly)
- `ASHRAF_COLD_Formatted_Plan_Farouk.xlsx`
- `ALI_AMIN_Formatted_Plan_Farouk.xlsx`
- `Plan - Farouk - Sorted by Weeks.xlsx`

Other production sub-departments exist in the schema (`cutting`, `punch`, `bending`, `refrigeration`, `electricity`, `gas`, `injection`, `paints`, `blacksmithing`, `turning`, `finishing`, `external_installations`) but were not in `_temp`. The model should allow them without new tables.

## What the Excel boards are

Each covered department currently keeps two views of the same backlog:

- **خطة تحميل**: remaining work, work-order date, delivery date, current action, family quantity columns.
- **خطة أسبوعية**: the same rows grouped by week (`WK 52`, `WK 53`, `WK 1`, ...), with weekly totals.

Loading view and weekly view are two reads of the same lines, not two stored documents.

Week rule from the cold template: Saturday to Friday. The first plan week starts 19/12/2026 as WK 52. 2027 numbering restarts at WK 1 on Saturday 2/1/2027. Rows with no date go under **بدون موعد**.

Most quantity columns are department family buckets, not product codes. Examples: hot `طواهى و بوتاجازات`, cold `ثلاجة رأسية 1 باب`, neutral `وحدات أرفف`. Domestic kitchens go further and count components (`وحدات علوية`, `سفلية`, `أدراج`, `دواليب رأسية`, `ترولليات`), not finished catalog items.

## Orders split into batches

Batches appear in three shapes: one row with several dates, one order split into several weekly rows, and undated work waiting on the customer.

1. **Red Sea shipyard, مراكب رزق**
   - Loading sheets keep one row and put two dates in the delivery cell.
   - Hot: 6 cookers. Notes: deliver 2 cookers on 31-12-2026 and 2 on 15-01-2027.
   - Neutral: 6 hoods. Same two dates, 2 hoods each.
   - Domestic loading: 6 kitchens remaining, 54 pieces. Notes: 2 cookers / 18 pieces on 31-12-2026, then 2 cookers / 18 pieces on 15-01-2027.
   - Domestic weekly sheet already splits that order into 3 rows of 18 pieces: batch 1 in WK 53, batch 2 in WK 2, batch 3 under no date. The note says the type mix is estimated.

2. **Red Sea shipyard, مراكب عزم**
   - Loading sheets keep one remaining-work row.
   - Notes mention a later partial delivery: 2 cookers / 2 kitchens on 15-01-2027.
   - Weekly sheets currently place the remaining quantity on that one date.

3. **مابسو للمعدات البحرية**
   - Cold plan has two separate rows (6 and 4 upright fridges), both undated. Note: delivery on customer request in batches.
   - Domestic loading also has two Mabsou rows (24 and 8 pieces), same undated customer-request rule.
   - Hot has one undated row of 2 cookers with the same note.

4. **تنمية الريف المصري**, neutral loading sheet
   - One row of 80 items. Note: prepare the first batch, second batch 17/01/2026.
   - The weekly sheet currently shows the full 80 on 2027-01-07, so the batch split is only in the loading note.

Same contract may appear on several department plans. Same contract may appear more than once on one department when delivery is split.

## Rows that are not catalog products

A first version that required `product_units` or catalog products would have rejected a large part of the live Excel board. Examples found in the files:

- Neutral weekly, **حاتم بدوى**: "تركيب الضلف لمساعدة المطابخ المنزلية وتشطيب الصناعى". No quantities. Help work for another department.
- Neutral, **ألايد فندق سول**: 90 remaining hood filters, not 90 hoods. Pool-bar row is also filters, plus a note about a removable table.
- Neutral, **شيخ المندي**: "تجاليد وأعمال استانلس مختلفة", counted across sinks / chassis / wall shelves.
- Neutral, **مطعم المحمدي**: 8 hood filters, with quantities sitting in shelves and trolleys.
- Hot, **حديد عز**: 20 chair units in `أخرى`.
- Cold, **ألايد بار حمام السباحة**: 1 bakery display unit in `أخرى`.
- Cold, **موج**: remaining salad-fridge top only, counted as 1 counter fridge.
- Cold, **تاور للإنشاءات**: 14 drain grills marked cancelled. They stay in the grill column and are subtracted only from the equipment total.
- Domestic, **كشرى التحرير**: 2 waste trolleys, note `سايد ستاشن ساخن`.
- Domestic, **جرين هاوس / ألايد**: waste trolleys only.
- Domestic, **أيمن العيوطى**: kitchen already delivered, 2 remaining units.
- Several shipyard rows describe a custom cooker: "طاهى 4 بلاطة بالفرن أبعاد 80×70×90 سم (نمط المراكب)".

Cold totals treat drain grills and `أخرى` differently from other families. That rule is department-specific.

Excel customer names are informal (`تراسانة` / `ترسانة`, site suffixes). Matching to `customers` would have been manual if links stayed optional.

Dates in the sheets are messy: mixed `DD/MM` vs `MM/DD`, years written as 2026 when the work order is later, multi-date cells.

## Existing schema grain at the start of the session

`production-plans.ts` already existed as a dated `PPL-` header:

- Header: `name`, `start_date`, `end_date`, `notes`.
- Items: one `product_unit_id` plus one `production_stage` (production sub-department), with `start_date`, `estimated_end_date`, `completed_at`, `cancelled_at`.
- Child notes: `production_plan_item_notes`.
- Inventory issues already point at `production_plan_items` through `inventory_transactions.production_plan_item_id`.
- Contract cancel already marks open plan items cancelled.
- `product_units.produced_at` was derived from the last completed plan item for that unit.

Product routes live on `product_production_routes`: ordered departments with completion-percentage weights that sum to 100%.

Customer receptions already track product units one row per unit, plus sold material quantities with `contract_item_id`, `quantity`, and `unit_of_measurement_selected`. That pattern later became the model for plan children.

## Options considered

**Option A: put the Excel cycle into `production_plans`**

- One production-plan name.
- The old item grain required a product unit and a route stage.
- No department header, family quantity, batch, or undated bucket.

**Option B: separate department loading-plan module**

- Matches the Excel cycle.
- Can store family quantities, batches, undated rows, and non-catalog work.
- Leaves native unit execution intact until a later link.

**Option C: Excel clone with one table per department and fixed columns**

- Fastest visual match.
- Departments have different columns.
- Weekly vs loading would duplicate documents.
- Hard to query across departments.

First recommendation was Option B: ship the department weekly/loading cycle as a live operational board, and leave `production_plans.ts` for later unit + route-stage execution. Do not name it `legacy_*` unless the board will be retired. Store one backlog per department. Keep links optional in v1 so unmatched Excel rows can still be entered.

The user then changed that direction.

## How the design evolved

### 1. Required contract links and catalog selection

The user asked to:

- Link the contract review on every item. Customer name is derived from the contract.
- Let the user select products from the contract items.
- Auto-calculate quantities from product categories.
- Skip issue-permit links and skip `produced_at` writes in this phase.
- Start with the database only.

Category grouping: store the selected contract items only. The board can group by main or sub category later. Do not store family quantity columns.

Quantity: store a planned quantity on each selected contract item, defaulting to the contract-item quantity, and allow a smaller remaining or batch quantity.

Item grain at this stage: one item per contract review and delivery batch, so a split order can occupy more than one week.

Board shape at this stage: living board with no plan header. Items belong directly to a production sub-department. Weekly view is a query grouped by delivery date.

Line filter: active manufactured product lines, even if the product route does not include this department. Route membership is not required in this phase.

### 2. Rename to loading plan, units, and materials

The user asked to:

- Rename the feature to loading plan.
- Explain `delivery_date` vs `planned_delivery_date`.
- Add `cancelled_by` and cancellation reason.
- Track product units the same way `customer-receptions.ts` does.
- Add materials too.

Material meaning: sold contract material lines, same reception pattern (`contract_item_id` + quantity + unit). This is not BOM / warehouse consumption.

Units: active units of manufactured products on that contract review. Imported units stay out.

Unit membership first choice: factory-wide uniqueness (a unit on only one loading-plan batch in the whole factory). After reconsideration: once per department. The same unit may appear on plans of different departments, but at most once per department among active rows. Department boards run in parallel, and a unit normally visits several route stages.

At this stage the tables were going to be `loading_plan_items`, `loading_plan_item_units`, and `loading_plan_material_items`. Native `production_plans` would stay the later unit + stage model.

A loading-plan item should carry at least one unit or one material line.

Sold materials are not tied to a production department by the contract itself. In this schema any department batch may carry a contract material line, with quantity capped per department.

### 3. Merge question

The user noticed the loading-plan design was close to `production-plans.ts` and asked whether to merge for consistency. They also asked to ignore the `inventoryTransactions` relationship for this discussion.

First answer: keep them separate. Loading plans were contract + department + batch boards with many units and material quantities. `production_plans.ts` was a dated plan whose items were one unit + one route stage. Inventory issues, contract cancel, and `produced_at` already depended on that grain. Putting both table sets in one file would only mix two names.

The user chose keep-separate at that moment. That decision was later reversed.

### 4. Manufactured materials, dates, and unfinished units

Materials on the plan must always be `materials.material_type = manufactured_material`. If the database does not need a type column, handle that in app logic later. Raw materials, spare parts, tools, and supplied products stay out of this plan.

The user asked again about the two delivery dates, and what happens if some product units are not finished in a batch.

Unfinished-unit options discussed:

- Keep status on the batch and move unfinished units onto a new batch. No per-unit completion in this phase.
- Add `completed_at` on each unit row, so a batch can stay open while some units are done.
- Leave unfinished units on the same batch and only change batch dates or status.

Because unfinished units needed per-unit completion, the design moved to `production_plan_items.completed_at` and `product_units.produced_at`. The keep-separate decision was reopened.

Header options if merging:

- Change `production_plans` into a department header. Batches, units, and manufactured-material lines hang under it. Unit rows keep `completed_at`.
- Keep the current `PPL-` dated header and add contract, batch, dates, units, and materials onto that model.
- Drop the header and store unit rows and material lines directly.

Chosen header: one living `production_plans` header per production sub-department. Name can be production plan again. The dated `name`, `start_date`, and `end_date` fields are replaced by that department header.

Unfinished units stay on the same batch unless planning later moves them. A batch may contain both finished and unfinished units.

### 5. Drop stored completion and customer delivery date

The user asked to:

- Remove `completion_percentage` because it will be derived from children.
- Remove `delivery_date` and keep `planned_delivery_date`.

Completion is derived later from children. Unit rows already have `completed_at`. Material lines have no completion timestamp, so a materials-only batch needs a derivation rule when the API is built.

Weekly grouping uses `planned_delivery_date`. A null value is the undated bucket. Customer / contract delivery timing stays on `contracts.delivery_time` if a screen needs it.

## Delivery dates

These started as two Excel columns:

- `delivery_date`: `تاريخ التسليم`, the customer/order delivery date for that batch. The weekly view would have grouped by this date. Null meant **بدون موعد**.
- `planned_delivery_date`: `تاريخ التسليم المخطط من المصنع`, the factory planned delivery date. Planning fills this when the factory date differs from the customer date.

Example discussed: customer date 31 Dec, factory plans 28 Dec or slips to 5 Jan.

A contract can split into batches with different dates, so neither column should be copied from `contracts.delivery_time`.

Final decision: keep only `planned_delivery_date` on the batch. Drop `delivery_date`.

## Completion

Batch status is not enough. Completion lives on the unit row:

- `production_plan_items.completed_at` null: this unit is still open on this department plan.
- `production_plan_items.completed_at` set: this department finished that unit.
- `product_units.produced_at` is set only when the last route stage for that unit has `completed_at`. A unit can be finished in cutting and still unfinished in paints.

Do not store `completion_percentage` on the batch. Derive it later from children: unit rows with `completed_at`, and material lines as defined when the API exists.

Completing a unit sets `completed_at` on that department item only after prior route stages are complete.

## Final agreed model

Use the name **production plan**. Evolve `production-plans.ts`. Do not add a separate loading-plan module.

```text
production_plans  (one living header per production_sub_department)
  production_plan_batches  (one contract review + one delivery batch)
    contracts.customer_id     -> customer name
    contracts.started_at      -> work-order date
    production_plan_items     -> one manufactured product unit
    production_plan_material_items -> manufactured-material contract line
```

- One living `production_plans` header per `production_sub_department`.
- Under the header: batches. One batch = one contract review + one delivery batch.
- `contract_id` is required on the batch. Do not store customer name or `customer_id`.
- Product units hang under the batch, one row per unit.
- Material lines hang under the batch: `contract_item_id` + quantity + unit.
- Weekly view is a later query from batch `planned_delivery_date`.
- Same contract may appear on several department plans, and more than once on one department when delivery is split.
- A manufactured unit may appear on plans of different departments, at most once per department among active rows.

## Schema implemented in this session

Database-only first phase. No Nest module, no UI, no Excel import, no issue-permit links, no inventory issue posting. Agents did not run `db:generate`, `db:migrate`, or `db:triggers`.

### `production_plans`

Keep `id`, `code` (`PPL-`), `notes`, `created_at`, `created_by`.

Add required unique `production_sub_department`.

Drop `name`, `start_date`, `end_date`.

### `production_plan_batches`

- `id`, `plan_id`, required `contract_id`
- `batch_number` integer, default 1, `> 0`
- `planned_delivery_date` nullable
- `current_action` text nullable
- `manufacturing_status`: `not_started`, `in_production`, `assembling`, `ready_for_delivery`, `delivered`, `on_hold`
- `notes` nullable
- `cancelled_at`, `cancelled_by`, `cancellation_reason`, paired together. Reason must be non-blank when cancelled.
- `created_at`, `created_by`
- Partial unique `(plan_id, contract_id, batch_number)` where `cancelled_at IS NULL`

### `production_plan_items`

Keep `id`, `product_unit_id`, `completed_at`, `cancelled_at`, `notes`.

Replace `plan_id` with required `batch_id`.

Drop `production_stage`. Department comes from the parent plan.

Drop `start_date` and `estimated_end_date`.

Keep `production_plan_item_notes`.

Unique `(batch_id, product_unit_id)`.

Same unit at most once per department among active batches is app-checked.

### `production_plan_material_items`

- `id`, `batch_id`, required `contract_item_id`
- `quantity` numeric `> 0`
- `unit_of_measurement_selected` required
- Optional `notes`
- Unique `(batch_id, contract_item_id)`
- Manufactured-material type is app-checked later, not a DB column

## Application-checked rules

These cannot all live in the database. They belong in later Nest services and are documented in `application-logic.md`.

- Batch must have at least one unit or one material line.
- Unit belongs to the batch `contract_id`, is not cancelled, product `source_type = manufactured`.
- Same unit at most once per department among active batches.
- Material line belongs to the batch contract, is active, `item_type = material`, and `material_type = manufactured_material`.
- Material unit is the base unit or a conversion.
- Across active batches of the same department, summed material quantity for one contract item cannot exceed that line quantity in base units.
- Completing a unit sets `completed_at` on that department item only after prior route stages are complete.
- `product_units.produced_at` is set when the last route stage item for that unit has `completed_at`.
- Batch completion percentage is computed from children, not persisted.
- Weekly placement uses `planned_delivery_date`.
- Customer comes from `contracts.customer_id`.
- Work-order date comes from `contracts.started_at`.
- Cancel sets the cancel trio together.

Earlier quantity rules from the product-line design, before units replaced selected contract product lines:

- Planned quantity defaults to the contract-item quantity and may be smaller for remaining work or a batch split.
- `planned_quantity <= contract_items.quantity`.
- Across active batches of the same department, summed planned quantity for one contract item cannot exceed that line quantity.

Those product-line quantity rules were superseded when tracking moved to individual `product_units`. Material quantity still uses the contract-item cap in base units.

## Existing dependents kept consistent

- `inventory_transactions.production_plan_item_id` still points at the unit item row. Inventory issue wiring itself is out of scope.
- `product_units.produced_at` comment and relation stay tied to the last completed route stage.
- Contract cancel / in-use checks still use plan-item `product_unit_id`, `cancelled_at`, and `completed_at`.
- `triggers.sql`: `PPL-` code trigger stays. Audit linkage now covers batches, items, notes, and material lines.
- Docs: `tables-summary.md`, `application-logic.md`, `db-duplications.md`, `README.md`.
- erp-app `audit-tables.ts` lists the new audited tables.

Skip material-merge, material-delete, and customer-merge: the new tables reference `contracts.id`, `contract_items.id`, and `product_units.id`, not `customers.id` or `materials.code`.

## Out of scope for this phase

- Nest CRUD, permissions, and `/production/plans` UI.
- Inventory issue posting.
- Excel import of the `_temp` workbooks.
- Requiring product-route membership when adding a unit to a department plan.
- Sold contract materials other than `manufactured_material`.
- Issue-permit links.
- Writing `produced_at` from this phase. The derivation rule is documented for later services.

## Ideas discussed and later dropped or deferred

- Separate loading-plan / department-plan tables beside native `production_plans`.
- Naming the feature loading plan.
- Optional contract / customer links so unmatched Excel rows can be saved as text.
- Storing department family quantity columns.
- Selecting contract product lines with a planned quantity, instead of serial units.
- Factory-wide uniqueness of a unit on only one department board.
- Requiring the product route to include the department before a line can be planned there.
- One plan header per department per week, as a closed weekly document.
- Stored `completion_percentage` on the batch.
- Stored `delivery_date` beside `planned_delivery_date`.
- BOM / warehouse consumption materials on the plan.
- Supplied products and other sold material types on the plan.
- Non-catalog Excel work: help work, filters, cladding, chair units, remaining parts, cancelled drain grills.
- Excel import, weekly UI, and Saturday-start week documents.

The current schema is the ERP production-plan board: contract batches, manufactured units, and manufactured-material lines. Importing the live Excel boards later will need a mapping for remaining family quantities, non-catalog rows, and unmatched customer names.

## Later phases

1. Developer runs `npm run db:generate`, then `db:migrate`, then `db:triggers`.
2. Nest CRUD and permissions for department plans, batches, units, and manufactured-material lines.
3. Production-plan UI, including loading view and weekly view grouped by `planned_delivery_date`.
4. Material-line completion rule for batch percentage, especially materials-only batches.
5. Inventory issue posting against `production_plan_items`.
6. Optional Excel import / mapping from `_temp`.
7. Decide whether help work and non-catalog rows need a later home.
