ALTER TABLE "audit_logs" ADD COLUMN "operation_name" text;--> statement-breakpoint
CREATE INDEX "al_operation_name_idx" ON "audit_logs" USING btree ("operation_name");