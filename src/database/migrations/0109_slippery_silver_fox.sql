ALTER TYPE "public"."permission" ADD VALUE 'add_product_dimension' BEFORE 'add_product_category';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'update_product_dimension' BEFORE 'add_product_category';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'delete_product_dimension' BEFORE 'add_product_category';