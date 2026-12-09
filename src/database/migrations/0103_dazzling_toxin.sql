ALTER TYPE "public"."permission" ADD VALUE 'read_sales_contracts_summary_report' BEFORE 'add_product';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'read_sales_item_sales_report' BEFORE 'add_product';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'read_sales_product_history_report' BEFORE 'add_product';