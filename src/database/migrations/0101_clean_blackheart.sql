ALTER TYPE "public"."permission" ADD VALUE 'cancel_legacy_issue_permit' BEFORE 'add_legacy_receipt_permit';--> statement-breakpoint
ALTER TYPE "public"."permission" ADD VALUE 'restore_legacy_issue_permit' BEFORE 'add_legacy_receipt_permit';--> statement-breakpoint
ALTER TABLE "legacy_issue_permits" ADD COLUMN "cancellation_reason" text;--> statement-breakpoint
ALTER TABLE "legacy_issue_permits" ADD COLUMN "cancelled_by" uuid;--> statement-breakpoint
ALTER TABLE "legacy_issue_permits" ADD CONSTRAINT "lip_cancelled_by_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "legacy_issue_permit_cancelled_by_idx" ON "legacy_issue_permits" USING btree ("cancelled_by");--> statement-breakpoint
ALTER TABLE "legacy_issue_permits" ADD CONSTRAINT "legacy_issue_permit_cancellation_reason_required" CHECK (("legacy_issue_permits"."is_cancelled" = true) = ("legacy_issue_permits"."cancellation_reason" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "legacy_issue_permits" ADD CONSTRAINT "legacy_issue_permit_cancelled_by_required" CHECK (("legacy_issue_permits"."is_cancelled" = true) = ("legacy_issue_permits"."cancelled_by" IS NOT NULL));