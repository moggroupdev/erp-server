CREATE TYPE "public"."product_bom_status" AS ENUM('draft', 'in_review', 'ready');--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'set_product_bom_status' BEFORE 'read_inventory_transactions';--> statement-breakpoint
ALTER TABLE "product_dimensions" ADD COLUMN "bom_status" "product_bom_status" DEFAULT 'draft' NOT NULL;