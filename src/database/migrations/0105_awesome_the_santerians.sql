ALTER TYPE "public"."permission" ADD VALUE 'read_customer_receptions' BEFORE 'add_material';--> statement-breakpoint
ALTER TABLE "customer_receptions" DROP CONSTRAINT "customer_receptions_customer_id_customers_id_fk";
--> statement-breakpoint
DROP INDEX "customer_receptions_customer_id_idx";--> statement-breakpoint
ALTER TABLE "customer_receptions" ADD COLUMN "legacy_number" integer;--> statement-breakpoint
ALTER TABLE "customer_receptions" ADD COLUMN "contract_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "customer_receptions" ADD CONSTRAINT "customer_receptions_contract_id_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."contracts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "customer_receptions_contract_id_idx" ON "customer_receptions" USING btree ("contract_id");--> statement-breakpoint
ALTER TABLE "customer_receptions" DROP COLUMN "customer_id";--> statement-breakpoint
ALTER TABLE "customer_receptions" ADD CONSTRAINT "customer_receptions_legacy_number_unique" UNIQUE("legacy_number");--> statement-breakpoint
ALTER TABLE "customer_receptions" ADD CONSTRAINT "customer_receptions_legacy_number_positive" CHECK ("customer_receptions"."legacy_number" IS NULL OR "customer_receptions"."legacy_number" > 0);