ALTER TABLE "production_plan_material_items" DROP CONSTRAINT "ppmi_completed_quantity_lte_quantity";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP CONSTRAINT "ppmi_terminal_exclusive";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP CONSTRAINT "ppmi_completed_qty_matches";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP CONSTRAINT "ppmi_carried_over_qty_set";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP CONSTRAINT "ppmi_completed_by_requires_at";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP CONSTRAINT "ppmi_cancelled_by_requires_at";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP CONSTRAINT "ppmi_carried_over_by_requires_at";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP CONSTRAINT "ppmi_completed_quantity_non_negative";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP CONSTRAINT "ppmi_completed_by_fk";
--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP CONSTRAINT "ppmi_cancelled_by_fk";
--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP CONSTRAINT "ppmi_carried_over_by_fk";
--> statement-breakpoint
DROP INDEX "ppmi_completed_at_idx";--> statement-breakpoint
DROP INDEX "ppmi_completed_by_idx";--> statement-breakpoint
DROP INDEX "ppmi_cancelled_at_idx";--> statement-breakpoint
DROP INDEX "ppmi_cancelled_by_idx";--> statement-breakpoint
DROP INDEX "ppmi_carried_over_at_idx";--> statement-breakpoint
DROP INDEX "ppmi_carried_over_by_idx";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ALTER COLUMN "completed_quantity" SET DEFAULT 0;--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ALTER COLUMN "completed_quantity" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ADD COLUMN "cancelled_quantity" numeric(18, 6) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ADD COLUMN "carried_over_quantity" numeric(18, 6) DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP COLUMN "completed_at";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP COLUMN "completed_by";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP COLUMN "cancelled_at";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP COLUMN "cancelled_by";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP COLUMN "carried_over_at";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" DROP COLUMN "carried_over_by";--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ADD CONSTRAINT "ppmi_cancelled_quantity_non_negative" CHECK ("production_plan_material_items"."cancelled_quantity" >= 0);--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ADD CONSTRAINT "ppmi_carried_over_quantity_non_negative" CHECK ("production_plan_material_items"."carried_over_quantity" >= 0);--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ADD CONSTRAINT "ppmi_progress_qty_lte_quantity" CHECK ("production_plan_material_items"."completed_quantity" + "production_plan_material_items"."cancelled_quantity" + "production_plan_material_items"."carried_over_quantity" <= "production_plan_material_items"."quantity");--> statement-breakpoint
ALTER TABLE "production_plan_material_items" ADD CONSTRAINT "ppmi_completed_quantity_non_negative" CHECK ("production_plan_material_items"."completed_quantity" >= 0);