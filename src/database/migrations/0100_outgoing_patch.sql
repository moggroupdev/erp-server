ALTER TYPE "public"."permission" ADD VALUE 'add_supplier_advance_payment_certificate' BEFORE 'add_customer';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'read_supplier_advance_payment_certificates' BEFORE 'add_customer';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'update_supplier_advance_payment_certificate' BEFORE 'add_customer';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'delete_supplier_advance_payment_certificate' BEFORE 'add_customer';--> statement-breakpoint
CREATE TABLE "supplier_advance_payment_certificates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"supplier_id" uuid NOT NULL,
	"valid_from" date NOT NULL,
	"valid_to" date NOT NULL,
	"request_number" text,
	"office_reference_number" text,
	"issued_number" text,
	"notice_date" date,
	"notes" text,
	"filename" text,
	"original_filename" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" uuid NOT NULL,
	CONSTRAINT "sapc_valid_range" CHECK ("supplier_advance_payment_certificates"."valid_from" <= "supplier_advance_payment_certificates"."valid_to"),
	CONSTRAINT "sapc_filename_pair" CHECK (("supplier_advance_payment_certificates"."filename" IS NULL) = ("supplier_advance_payment_certificates"."original_filename" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "supplier_advance_payment_certificates" ADD CONSTRAINT "supplier_advance_payment_certificates_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_advance_payment_certificates" ADD CONSTRAINT "supplier_advance_payment_certificates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sapc_supplier_id_idx" ON "supplier_advance_payment_certificates" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "sapc_valid_from_idx" ON "supplier_advance_payment_certificates" USING btree ("valid_from");--> statement-breakpoint
CREATE INDEX "sapc_created_by_idx" ON "supplier_advance_payment_certificates" USING btree ("created_by");