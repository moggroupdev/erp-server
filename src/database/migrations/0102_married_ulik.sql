CREATE TYPE "public"."line_item_type" AS ENUM('product', 'material');--> statement-breakpoint
CREATE TABLE "customer_reception_material_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_reception_id" uuid NOT NULL,
	"contract_item_id" uuid NOT NULL,
	"quantity" numeric(18, 6) NOT NULL,
	"unit_of_measurement_selected" "material_unit" NOT NULL,
	"notes" text,
	CONSTRAINT "crmi_reception_contract_item_unique" UNIQUE("customer_reception_id","contract_item_id"),
	CONSTRAINT "crmi_quantity_positive" CHECK ("customer_reception_material_items"."quantity" > 0)
);
--> statement-breakpoint
CREATE TABLE "delivery_material_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"delivery_id" uuid NOT NULL,
	"contract_item_id" uuid NOT NULL,
	"quantity" numeric(18, 6) NOT NULL,
	"unit_of_measurement_selected" "material_unit" NOT NULL,
	"notes" text,
	CONSTRAINT "dmi_delivery_contract_item_unique" UNIQUE("delivery_id","contract_item_id"),
	CONSTRAINT "dmi_quantity_positive" CHECK ("delivery_material_items"."quantity" > 0)
);
--> statement-breakpoint
ALTER TABLE "inventory_transactions" DROP CONSTRAINT "inv_tx_source_non_conflicting";--> statement-breakpoint
ALTER TABLE "product_units" DROP CONSTRAINT "product_units_contract_item_id_contract_items_id_fk";
--> statement-breakpoint
ALTER TABLE "contract_items" ALTER COLUMN "product_dimension_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "contract_items" ALTER COLUMN "product_code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "contract_items" ALTER COLUMN "quantity" SET DATA TYPE numeric(18, 6);--> statement-breakpoint
ALTER TABLE "contract_items" ALTER COLUMN "quantity" SET DEFAULT 1;--> statement-breakpoint
ALTER TABLE "inquiry_items" ALTER COLUMN "product_dimension_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "inquiry_items" ALTER COLUMN "product_code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "inquiry_items" ALTER COLUMN "quantity" SET DATA TYPE numeric(18, 6);--> statement-breakpoint
ALTER TABLE "inquiry_items" ALTER COLUMN "quantity" SET DEFAULT 1;--> statement-breakpoint
ALTER TABLE "offer_items" ALTER COLUMN "product_dimension_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "offer_items" ALTER COLUMN "product_code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "offer_items" ALTER COLUMN "quantity" SET DATA TYPE numeric(18, 6);--> statement-breakpoint
ALTER TABLE "offer_items" ALTER COLUMN "quantity" SET DEFAULT 1;--> statement-breakpoint
ALTER TABLE "contract_items" ADD COLUMN "item_type" "line_item_type" DEFAULT 'product' NOT NULL;--> statement-breakpoint
ALTER TABLE "contract_items" ADD COLUMN "material_code" text;--> statement-breakpoint
ALTER TABLE "contract_items" ADD COLUMN "unit_of_measurement_selected" "material_unit";--> statement-breakpoint
ALTER TABLE "inquiry_items" ADD COLUMN "item_type" "line_item_type" DEFAULT 'product' NOT NULL;--> statement-breakpoint
ALTER TABLE "inquiry_items" ADD COLUMN "material_code" text;--> statement-breakpoint
ALTER TABLE "inquiry_items" ADD COLUMN "unit_of_measurement_selected" "material_unit";--> statement-breakpoint
ALTER TABLE "offer_items" ADD COLUMN "item_type" "line_item_type" DEFAULT 'product' NOT NULL;--> statement-breakpoint
ALTER TABLE "offer_items" ADD COLUMN "material_code" text;--> statement-breakpoint
ALTER TABLE "offer_items" ADD COLUMN "unit_of_measurement_selected" "material_unit";--> statement-breakpoint
ALTER TABLE "inventory_transactions" ADD COLUMN "contract_id" uuid;--> statement-breakpoint
ALTER TABLE "customer_reception_material_items" ADD CONSTRAINT "crmi_reception_id_fk" FOREIGN KEY ("customer_reception_id") REFERENCES "public"."customer_receptions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_reception_material_items" ADD CONSTRAINT "crmi_contract_item_id_fk" FOREIGN KEY ("contract_item_id") REFERENCES "public"."contract_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_material_items" ADD CONSTRAINT "dmi_delivery_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."deliveries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_material_items" ADD CONSTRAINT "dmi_contract_item_id_fk" FOREIGN KEY ("contract_item_id") REFERENCES "public"."contract_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "crmi_reception_id_idx" ON "customer_reception_material_items" USING btree ("customer_reception_id");--> statement-breakpoint
CREATE INDEX "crmi_contract_item_id_idx" ON "customer_reception_material_items" USING btree ("contract_item_id");--> statement-breakpoint
CREATE INDEX "dmi_delivery_id_idx" ON "delivery_material_items" USING btree ("delivery_id");--> statement-breakpoint
CREATE INDEX "dmi_contract_item_id_idx" ON "delivery_material_items" USING btree ("contract_item_id");--> statement-breakpoint
ALTER TABLE "contract_items" ADD CONSTRAINT "contract_items_material_code_materials_code_fk" FOREIGN KEY ("material_code") REFERENCES "public"."materials"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inquiry_items" ADD CONSTRAINT "inquiry_items_material_code_materials_code_fk" FOREIGN KEY ("material_code") REFERENCES "public"."materials"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "offer_items" ADD CONSTRAINT "offer_items_material_code_materials_code_fk" FOREIGN KEY ("material_code") REFERENCES "public"."materials"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inv_tx_contract_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_units" ADD CONSTRAINT "pu_contract_item_id_fk" FOREIGN KEY ("contract_item_id") REFERENCES "public"."contract_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contract_items_material_code_idx" ON "contract_items" USING btree ("material_code");--> statement-breakpoint
CREATE UNIQUE INDEX "contract_items_active_material_unique" ON "contract_items" USING btree ("contract_id","material_code") WHERE "contract_items"."material_code" IS NOT NULL AND "contract_items"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "inquiry_items_material_code_idx" ON "inquiry_items" USING btree ("material_code");--> statement-breakpoint
CREATE INDEX "offer_items_material_code_idx" ON "offer_items" USING btree ("material_code");--> statement-breakpoint
CREATE INDEX "inv_tx_contract_id_idx" ON "inventory_transactions" USING btree ("contract_id");--> statement-breakpoint
ALTER TABLE "inquiry_items" ADD CONSTRAINT "inquiry_items_inquiry_material_unique" UNIQUE("inquiry_id","material_code");--> statement-breakpoint
ALTER TABLE "offer_items" ADD CONSTRAINT "offer_items_offer_material_unique" UNIQUE("offer_id","material_code");--> statement-breakpoint
ALTER TABLE "contract_items" ADD CONSTRAINT "contract_items_item_shape" CHECK ((
        ("contract_items"."item_type" = 'product'
          AND "contract_items"."product_dimension_id" IS NOT NULL
          AND "contract_items"."product_code" IS NOT NULL
          AND "contract_items"."material_code" IS NULL
          AND "contract_items"."unit_of_measurement_selected" IS NULL)
        OR
        ("contract_items"."item_type" = 'material'
          AND "contract_items"."material_code" IS NOT NULL
          AND "contract_items"."unit_of_measurement_selected" IS NOT NULL
          AND "contract_items"."product_dimension_id" IS NULL
          AND "contract_items"."product_code" IS NULL)
      ));--> statement-breakpoint
ALTER TABLE "contract_items" ADD CONSTRAINT "contract_items_product_quantity_whole" CHECK ("contract_items"."item_type" <> 'product' OR "contract_items"."quantity" = trunc("contract_items"."quantity"));--> statement-breakpoint
ALTER TABLE "inquiry_items" ADD CONSTRAINT "inquiry_items_item_shape" CHECK ((
        ("inquiry_items"."item_type" = 'product'
          AND "inquiry_items"."product_dimension_id" IS NOT NULL
          AND "inquiry_items"."product_code" IS NOT NULL
          AND "inquiry_items"."material_code" IS NULL
          AND "inquiry_items"."unit_of_measurement_selected" IS NULL)
        OR
        ("inquiry_items"."item_type" = 'material'
          AND "inquiry_items"."material_code" IS NOT NULL
          AND "inquiry_items"."unit_of_measurement_selected" IS NOT NULL
          AND "inquiry_items"."product_dimension_id" IS NULL
          AND "inquiry_items"."product_code" IS NULL)
      ));--> statement-breakpoint
ALTER TABLE "inquiry_items" ADD CONSTRAINT "inquiry_items_product_quantity_whole" CHECK ("inquiry_items"."item_type" <> 'product' OR "inquiry_items"."quantity" = trunc("inquiry_items"."quantity"));--> statement-breakpoint
ALTER TABLE "offer_items" ADD CONSTRAINT "offer_items_item_shape" CHECK ((
        ("offer_items"."item_type" = 'product'
          AND "offer_items"."product_dimension_id" IS NOT NULL
          AND "offer_items"."product_code" IS NOT NULL
          AND "offer_items"."material_code" IS NULL
          AND "offer_items"."unit_of_measurement_selected" IS NULL)
        OR
        ("offer_items"."item_type" = 'material'
          AND "offer_items"."material_code" IS NOT NULL
          AND "offer_items"."unit_of_measurement_selected" IS NOT NULL
          AND "offer_items"."product_dimension_id" IS NULL
          AND "offer_items"."product_code" IS NULL)
      ));--> statement-breakpoint
ALTER TABLE "offer_items" ADD CONSTRAINT "offer_items_product_quantity_whole" CHECK ("offer_items"."item_type" <> 'product' OR "offer_items"."quantity" = trunc("offer_items"."quantity"));--> statement-breakpoint
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inv_tx_contract_source_type_match" CHECK ("inventory_transactions"."contract_id" IS NULL OR "inventory_transactions"."transaction_type" IN ('issue', 'return'));--> statement-breakpoint
ALTER TABLE "inventory_transactions" ADD CONSTRAINT "inv_tx_source_non_conflicting" CHECK (num_nonnulls("inventory_transactions"."material_purchase_receipt_id", "inventory_transactions"."maintenance_order_id", "inventory_transactions"."outsourcing_order_id", "inventory_transactions"."outsourcing_receipt_id", "inventory_transactions"."production_plan_item_id", "inventory_transactions"."contract_id") <= 1);