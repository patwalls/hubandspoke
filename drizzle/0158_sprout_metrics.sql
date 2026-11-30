ALTER TABLE "accounts" ADD COLUMN "sprout_customer_profile_id" text;--> statement-breakpoint
ALTER TABLE "production_items" ADD COLUMN "views_source" text;--> statement-breakpoint
ALTER TABLE "production_items" ADD COLUMN "reach" integer;--> statement-breakpoint
ALTER TABLE "production_items" ADD COLUMN "shares" integer;