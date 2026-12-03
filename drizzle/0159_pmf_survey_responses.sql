CREATE TABLE "pmf_survey_responses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"round" text NOT NULL,
	"answer" text,
	"answered_at" timestamp with time zone,
	"dismissed_at" timestamp with time zone,
	"dismiss_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "pmf_survey_responses" ADD CONSTRAINT "pmf_survey_responses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uniq_pmf_survey_user_round" ON "pmf_survey_responses" USING btree ("user_id","round");