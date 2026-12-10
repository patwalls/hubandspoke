CREATE TABLE "dm_destination_suggestions" (
	"production_item_id" uuid PRIMARY KEY NOT NULL,
	"input_key" text NOT NULL,
	"destination" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dm_destination_suggestions" ADD CONSTRAINT "dm_destination_suggestions_production_item_id_production_items_id_fk" FOREIGN KEY ("production_item_id") REFERENCES "public"."production_items"("id") ON DELETE cascade ON UPDATE no action;