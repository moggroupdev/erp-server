ALTER TABLE "material_purchase_requisitions" ALTER COLUMN "production_sub_department" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "material_purchase_requisitions" ADD COLUMN "for_stock" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "mprq_for_stock_idx" ON "material_purchase_requisitions" USING btree ("for_stock") WHERE "material_purchase_requisitions"."for_stock" = true;--> statement-breakpoint
ALTER TABLE "material_purchase_requisitions" ADD CONSTRAINT "mprq_for_stock_department" CHECK ((
        "material_purchase_requisitions"."for_stock" = true
        AND "material_purchase_requisitions"."production_sub_department" IS NULL
        AND "material_purchase_requisitions"."production_sub_department_manager_id" IS NULL
      ) OR (
        "material_purchase_requisitions"."for_stock" = false
        AND "material_purchase_requisitions"."production_sub_department" IS NOT NULL
      ));