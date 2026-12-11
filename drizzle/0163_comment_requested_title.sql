ALTER TABLE "content_comments" ADD COLUMN "requested_title" text;--> statement-breakpoint
ALTER TABLE "content_comments" ADD COLUMN "title_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "content_comments" ADD COLUMN "title_used_at" timestamp with time zone;