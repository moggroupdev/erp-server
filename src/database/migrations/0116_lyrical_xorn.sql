ALTER TYPE "public"."permission" ADD VALUE 'read_customer_returns' BEFORE 'read_product_units';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'add_customer_return' BEFORE 'read_product_units';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'update_customer_return' BEFORE 'read_product_units';--> statement-breakpoint
CREATE TABLE "customer_return_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_return_id" uuid NOT NULL,
	"customer_reception_item_id" uuid NOT NULL,
	"notes" text,
	CONSTRAINT "customer_return_items_customer_reception_item_id_unique" UNIQUE("customer_reception_item_id")
);
--> statement-breakpoint
CREATE TABLE "customer_return_material_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_return_id" uuid NOT NULL,
	"customer_reception_material_item_id" uuid NOT NULL,
	"quantity" numeric(18, 6) NOT NULL,
	"unit_of_measurement_selected" "material_unit" NOT NULL,
	"notes" text,
	CONSTRAINT "curmi_return_reception_item_unique" UNIQUE("customer_return_id","customer_reception_material_item_id"),
	CONSTRAINT "curmi_quantity_positive" CHECK ("customer_return_material_items"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "customer_returns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"contract_id" uuid NOT NULL,
	"returned_at" timestamp with time zone NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid NOT NULL,
	CONSTRAINT "customer_returns_code_unique" UNIQUE("code")
);
--> statement-breakpoint
ALTER TABLE "customer_reception_items" DROP CONSTRAINT "customer_reception_items_product_unit_id_unique";--> statement-breakpoint
ALTER TABLE "delivery_items" DROP CONSTRAINT "delivery_items_product_unit_id_unique";--> statement-breakpoint
ALTER TABLE "installation_items" DROP CONSTRAINT "installation_items_product_unit_id_unique";--> statement-breakpoint
ALTER TABLE "customer_return_items" ADD CONSTRAINT "curi_return_id_fk" FOREIGN KEY ("customer_return_id") REFERENCES "public"."customer_returns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_items" ADD CONSTRAINT "curi_reception_item_id_fk" FOREIGN KEY ("customer_reception_item_id") REFERENCES "public"."customer_reception_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_material_items" ADD CONSTRAINT "curmi_return_id_fk" FOREIGN KEY ("customer_return_id") REFERENCES "public"."customer_returns"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_return_material_items" ADD CONSTRAINT "curmi_reception_mat_item_id_fk" FOREIGN KEY ("customer_reception_material_item_id") REFERENCES "public"."customer_reception_material_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_returns" ADD CONSTRAINT "customer_returns_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "curi_return_id_idx" ON "customer_return_items" USING btree ("customer_return_id");--> statement-breakpoint
CREATE INDEX "curmi_return_id_idx" ON "customer_return_material_items" USING btree ("customer_return_id");--> statement-breakpoint
CREATE INDEX "curmi_reception_mat_item_id_idx" ON "customer_return_material_items" USING btree ("customer_reception_material_item_id");--> statement-breakpoint
CREATE INDEX "customer_returns_contract_id_idx" ON "customer_returns" USING btree ("contract_id");--> statement-breakpoint
CREATE INDEX "customer_returns_returned_at_idx" ON "customer_returns" USING btree ("returned_at");--> statement-breakpoint
CREATE INDEX "customer_returns_created_by_idx" ON "customer_returns" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "customer_reception_items_product_unit_id_idx" ON "customer_reception_items" USING btree ("product_unit_id");--> statement-breakpoint
CREATE INDEX "delivery_items_product_unit_id_idx" ON "delivery_items" USING btree ("product_unit_id");--> statement-breakpoint
CREATE INDEX "installation_items_product_unit_id_idx" ON "installation_items" USING btree ("product_unit_id");