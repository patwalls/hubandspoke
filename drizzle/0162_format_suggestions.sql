CREATE TABLE "format_suggestions" (
	"production_item_id" uuid PRIMARY KEY NOT NULL,
	"brand" text NOT NULL,
	"format_name" text,
	"reason" text NOT NULL,
	"why" text,
	"formats_key" text NOT NULL,
	"dismissed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "format_suggestions" ADD CONSTRAINT "format_suggestions_production_item_id_production_items_id_fk" FOREIGN KEY ("production_item_id") REFERENCES "public"."production_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "format_suggestions_brand_idx" ON "format_suggestions" USING btree ("brand");--> statement-breakpoint
DO $$ BEGIN IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'loop_ro') THEN GRANT SELECT ON "format_suggestions" TO loop_ro; END IF; END $$;
