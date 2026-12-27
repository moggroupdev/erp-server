ALTER TYPE "public"."permission" ADD VALUE 'read_production_plans' BEFORE 'read_product_units';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'add_production_plan_batch' BEFORE 'read_product_units';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'update_production_plan_batch' BEFORE 'read_product_units';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'update_production_plan_items' BEFORE 'read_product_units';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'carry_over_production_plan_batch' BEFORE 'read_product_units';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'cancel_production_plan_batch' BEFORE 'read_product_units';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'clear_product_unit_production_finished_at' BEFORE 'read_product_units';--> statement-breakpoint
CREATE TABLE "production_plan_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"contract_id" uuid NOT NULL,
	"batch_number" integer DEFAULT 1 NOT NULL,
	"planned_delivery_date" timestamp with time zone,
	"current_action" text,
	"notes" text,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancellation_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid NOT NULL,
	CONSTRAINT "ppb_id_plan_id_unique" UNIQUE("id","plan_id"),
	CONSTRAINT "ppb_batch_number_positive" CHECK ("production_plan_batches"."batch_number" > 0),
	CONSTRAINT "ppb_cancel_pair" CHECK ((
        "production_plan_batches"."cancelled_at" IS NULL
        AND "production_plan_batches"."cancelled_by" IS NULL
        AND "production_plan_batches"."cancellation_reason" IS NULL
      ) OR (
        "production_plan_batches"."cancelled_at" IS NOT NULL
        AND "production_plan_batches"."cancelled_by" IS NOT NULL
        AND "production_plan_batches"."cancellation_reason" IS NOT NULL
        AND length(btrim("production_plan_batches"."cancellation_reason")) > 0
      ))
);
--> statement-breakpoint
CREATE TABLE "production_plan_material_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"batch_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"contract_item_id" uuid NOT NULL,
	"quantity" numeric(18, 6) NOT NULL,
	"completed_quantity" numeric(18, 6),
	"unit_of_measurement_selected" "material_unit" NOT NULL,
	"completed_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"carried_over_at" timestamp with time zone,
	"notes" text,
	CONSTRAINT "ppmi_batch_contract_item_unique" UNIQUE("batch_id","contract_item_id"),
	CONSTRAINT "ppmi_quantity_positive" CHECK ("production_plan_material_items"."quantity" > 0),
	CONSTRAINT "ppmi_completed_quantity_non_negative" CHECK ("production_plan_material_items"."completed_quantity" IS NULL OR "production_plan_material_items"."completed_quantity" >= 0),
	CONSTRAINT "ppmi_completed_quantity_lte_quantity" CHECK ("production_plan_material_items"."completed_quantity" IS NULL OR "production_plan_material_items"."completed_quantity" <= "production_plan_material_items"."quantity"),
	CONSTRAINT "ppmi_terminal_exclusive" CHECK ((
        ("production_plan_material_items"."completed_at" IS NOT NULL)::int
        + ("production_plan_material_items"."cancelled_at" IS NOT NULL)::int
        + ("production_plan_material_items"."carried_over_at" IS NOT NULL)::int
      ) <= 1),
	CONSTRAINT "ppmi_completed_qty_matches" CHECK ("production_plan_material_items"."completed_at" IS NULL OR "production_plan_material_items"."completed_quantity" = "production_plan_material_items"."quantity"),
	CONSTRAINT "ppmi_carried_over_qty_set" CHECK ("production_plan_material_items"."carried_over_at" IS NULL OR "production_plan_material_items"."completed_quantity" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "product_units" RENAME COLUMN "produced_at" TO "production_finished_at";--> statement-breakpoint
ALTER TABLE "production_plan_items" DROP CONSTRAINT "production_plan_items_estimated_end_date_gte_start_date";--> statement-breakpoint
ALTER TABLE "production_plan_items" DROP CONSTRAINT "production_plan_items_completed_at_gte_start_date";--> statement-breakpoint
ALTER TABLE "production_plan_items" DROP CONSTRAINT "production_plan_items_completed_cancelled_exclusive";--> statement-breakpoint
ALTER TABLE "production_plans" DROP CONSTRAINT "production_plans_end_date_gte_start_date";--> statement-breakpoint
ALTER TABLE "production_plan_items" DROP CONSTRAINT "production_plan_items_plan_id_production_plans_id_fk";
--> statement-breakpoint
ALTER TABLE "production_plan_items" DROP CONSTRAINT "production_plan_items_product_unit_id_product_units_id_fk";
--> statement-breakpoint
DROP INDEX "production_plan_items_plan_id_idx";--> statement-breakpoint
DROP INDEX "production_plan_items_product_unit_id_idx";--> statement-breakpoint
DROP INDEX "production_plan_items_production_stage_idx";--> statement-breakpoint
DROP INDEX "production_plan_items_completed_at_idx";--> statement-breakpoint
DROP INDEX "production_plan_items_cancelled_at_idx";--> statement-breakpoint
DROP INDEX "production_plan_items_plan_unit_stage_active_unique";--> statement-breakpoint
DROP INDEX "production_plans_name_idx";--> statement-breakpoint
DROP INDEX "production_plans_start_date_idx";--> statement-breakpoint
DROP INDEX "production_plans_end_date_idx";--> statement-breakpoint
DROP INDEX "product_units_produced_at_idx";--> statement-breakpoint
ALTER TABLE "production_plan_items" ADD COLUMN "batch_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "production_plan_items" ADD COLUMN "carried_over_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "production_plans" ADD COLUMN "production_sub_department" "production_sub_department" NOT NULL;--> statement-breakpoint
ALTER TABLE "production_plan_batches" ADD CONSTRAINT "ppb_plan_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."production_plans"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_batches" ADD CONSTRAINT "ppb_contract_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_batches" ADD CONSTRAINT "ppb_cancelled_by_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_batches" ADD CONSTRAINT "ppb_created_by_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ADD CONSTRAINT "ppmi_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."production_plan_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ADD CONSTRAINT "ppmi_batch_plan_fk" FOREIGN KEY ("batch_id","plan_id") REFERENCES "public"."production_plan_batches"("id","plan_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ADD CONSTRAINT "ppmi_contract_item_id_fk" FOREIGN KEY ("contract_item_id") REFERENCES "public"."contract_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ppb_plan_id_idx" ON "production_plan_batches" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "ppb_contract_id_idx" ON "production_plan_batches" USING btree ("contract_id");--> statement-breakpoint
CREATE INDEX "ppb_planned_delivery_date_idx" ON "production_plan_batches" USING btree ("planned_delivery_date");--> statement-breakpoint
CREATE INDEX "ppb_cancelled_at_idx" ON "production_plan_batches" USING btree ("cancelled_at");--> statement-breakpoint
CREATE INDEX "ppb_cancelled_by_idx" ON "production_plan_batches" USING btree ("cancelled_by");--> statement-breakpoint
CREATE INDEX "ppb_created_by_idx" ON "production_plan_batches" USING btree ("created_by");--> statement-breakpoint
CREATE UNIQUE INDEX "ppb_plan_contract_batch_active_unique" ON "production_plan_batches" USING btree ("plan_id","contract_id","batch_number") WHERE "production_plan_batches"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "ppmi_batch_id_idx" ON "production_plan_material_items" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "ppmi_plan_id_idx" ON "production_plan_material_items" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "ppmi_contract_item_id_idx" ON "production_plan_material_items" USING btree ("contract_item_id");--> statement-breakpoint
CREATE INDEX "ppmi_completed_at_idx" ON "production_plan_material_items" USING btree ("completed_at");--> statement-breakpoint
CREATE INDEX "ppmi_cancelled_at_idx" ON "production_plan_material_items" USING btree ("cancelled_at");--> statement-breakpoint
CREATE INDEX "ppmi_carried_over_at_idx" ON "production_plan_material_items" USING btree ("carried_over_at");--> statement-breakpoint
ALTER TABLE "production_plan_items" ADD CONSTRAINT "ppi_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."production_plan_batches"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_items" ADD CONSTRAINT "ppi_batch_plan_fk" FOREIGN KEY ("batch_id","plan_id") REFERENCES "public"."production_plan_batches"("id","plan_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_items" ADD CONSTRAINT "ppi_product_unit_id_fk" FOREIGN KEY ("product_unit_id") REFERENCES "public"."product_units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ppi_batch_id_idx" ON "production_plan_items" USING btree ("batch_id");--> statement-breakpoint
CREATE INDEX "ppi_plan_id_idx" ON "production_plan_items" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "ppi_product_unit_id_idx" ON "production_plan_items" USING btree ("product_unit_id");--> statement-breakpoint
CREATE INDEX "ppi_completed_at_idx" ON "production_plan_items" USING btree ("completed_at");--> statement-breakpoint
CREATE INDEX "ppi_cancelled_at_idx" ON "production_plan_items" USING btree ("cancelled_at");--> statement-breakpoint
CREATE INDEX "ppi_carried_over_at_idx" ON "production_plan_items" USING btree ("carried_over_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ppi_plan_unit_active_unique" ON "production_plan_items" USING btree ("plan_id","product_unit_id") WHERE "production_plan_items"."cancelled_at" IS NULL AND "production_plan_items"."carried_over_at" IS NULL;--> statement-breakpoint
CREATE INDEX "production_plans_created_by_idx" ON "production_plans" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "product_units_production_finished_at_idx" ON "product_units" USING btree ("production_finished_at");--> statement-breakpoint
ALTER TABLE "production_plan_items" DROP COLUMN "production_stage";--> statement-breakpoint
ALTER TABLE "production_plan_items" DROP COLUMN "start_date";--> statement-breakpoint
ALTER TABLE "production_plan_items" DROP COLUMN "estimated_end_date";--> statement-breakpoint
ALTER TABLE "production_plans" DROP COLUMN "name";--> statement-breakpoint
ALTER TABLE "production_plans" DROP COLUMN "start_date";--> statement-breakpoint
ALTER TABLE "production_plans" DROP COLUMN "end_date";--> statement-breakpoint
ALTER TABLE "production_plan_items" ADD CONSTRAINT "ppi_batch_product_unit_unique" UNIQUE("batch_id","product_unit_id");--> statement-breakpoint
ALTER TABLE "production_plans" ADD CONSTRAINT "production_plans_production_sub_department_unique" UNIQUE("production_sub_department");--> statement-breakpoint
ALTER TABLE "production_plan_items" ADD CONSTRAINT "ppi_terminal_exclusive" CHECK ((
        ("production_plan_items"."completed_at" IS NOT NULL)::int
        + ("production_plan_items"."cancelled_at" IS NOT NULL)::int
        + ("production_plan_items"."carried_over_at" IS NOT NULL)::int
      ) <= 1);