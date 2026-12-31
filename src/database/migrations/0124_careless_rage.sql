ALTER TABLE "production_plans" DROP CONSTRAINT "production_plans_created_by_users_id_fk";
--> statement-breakpoint
DROP INDEX "production_plans_created_by_idx";--> statement-breakpoint
ALTER TABLE "production_plan_items" ADD COLUMN "carried_over_by" uuid;--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ADD COLUMN "carried_over_by" uuid;--> statement-breakpoint
ALTER TABLE "production_plan_items" ADD CONSTRAINT "ppi_carried_over_by_fk" FOREIGN KEY ("carried_over_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ADD CONSTRAINT "ppmi_carried_over_by_fk" FOREIGN KEY ("carried_over_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ppi_carried_over_by_idx" ON "production_plan_items" USING btree ("carried_over_by");--> statement-breakpoint
CREATE INDEX "ppmi_carried_over_by_idx" ON "production_plan_material_items" USING btree ("carried_over_by");--> statement-breakpoint
ALTER TABLE "production_plans" DROP COLUMN "created_at";--> statement-breakpoint
ALTER TABLE "production_plans" DROP COLUMN "created_by";--> statement-breakpoint
ALTER TABLE "production_plan_items" ADD CONSTRAINT "ppi_carried_over_by_requires_at" CHECK ("production_plan_items"."carried_over_by" IS NULL OR "production_plan_items"."carried_over_at" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ADD CONSTRAINT "ppmi_carried_over_by_requires_at" CHECK ("production_plan_material_items"."carried_over_by" IS NULL OR "production_plan_material_items"."carried_over_at" IS NOT NULL);