ALTER TYPE "public"."permission" ADD VALUE 'add_product_dimension_drawing' BEFORE 'add_product_category';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'update_product_dimension_drawing' BEFORE 'add_product_category';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'delete_product_dimension_drawing' BEFORE 'add_product_category';--> statement-breakpoint
CREATE TABLE "product_dimension_drawings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"product_dimension_id" uuid NOT NULL,
	"title" text NOT NULL,
	"original_filename" text NOT NULL,
	"stored_filename" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid NOT NULL,
	CONSTRAINT "product_dimension_drawings_stored_filename_unique" UNIQUE("stored_filename")
);
--> statement-breakpoint
ALTER TABLE "product_dimension_drawings" ADD CONSTRAINT "product_dimension_drawings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_dimension_drawings" ADD CONSTRAINT "pdd_product_dimension_id_fk" FOREIGN KEY ("product_dimension_id") REFERENCES "public"."product_dimensions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pdd_product_dimension_id_idx" ON "product_dimension_drawings" USING btree ("product_dimension_id");