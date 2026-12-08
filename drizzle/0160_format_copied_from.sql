ALTER TABLE "formats" ADD COLUMN "copied_from_format_id" uuid;--> statement-breakpoint
ALTER TABLE "formats" ADD COLUMN "copied_parts" jsonb;--> statement-breakpoint
ALTER TABLE "formats" ADD CONSTRAINT "formats_copied_from_format_id_formats_id_fk" FOREIGN KEY ("copied_from_format_id") REFERENCES "public"."formats"("id") ON DELETE set null ON UPDATE no action;