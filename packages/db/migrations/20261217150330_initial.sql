CREATE TABLE "answer_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"encrypted_payload" text NOT NULL,
	"schema_version" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "checks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"posting_id" uuid NOT NULL,
	"summary" jsonb NOT NULL,
	"verdicts" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "companies" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"ats" text NOT NULL,
	"board_slug" text NOT NULL,
	"is_staffing" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_fetched_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_error" text,
	"consecutive_failures" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inbound_emails" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"received_at" timestamp with time zone NOT NULL,
	"kind" text NOT NULL,
	"sender_domain" text,
	"parsed" jsonb,
	"raw_blob_key" text,
	"raw_deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "job_runs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text NOT NULL,
	"stats" jsonb
);
--> statement-breakpoint
CREATE TABLE "llm_usage" (
	"id" uuid PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"purpose" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer NOT NULL,
	"output_tokens" integer NOT NULL,
	"cost_usd" numeric(12, 6) NOT NULL,
	"ok" boolean NOT NULL,
	"job_run_id" uuid
);
--> statement-breakpoint
CREATE TABLE "posting_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"posting_id" uuid NOT NULL,
	"type" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"details" jsonb
);
--> statement-breakpoint
CREATE TABLE "posting_questions" (
	"posting_id" uuid NOT NULL,
	"question_id" uuid NOT NULL,
	"required" boolean NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "posting_questions_posting_id_question_id_pk" PRIMARY KEY("posting_id","question_id")
);
--> statement-breakpoint
CREATE TABLE "postings" (
	"id" uuid PRIMARY KEY NOT NULL,
	"company_id" uuid NOT NULL,
	"ats" text NOT NULL,
	"board_slug" text NOT NULL,
	"external_job_id" text NOT NULL,
	"title" text NOT NULL,
	"it_track" text NOT NULL,
	"location" text,
	"remote" boolean,
	"apply_url" text NOT NULL,
	"job_url" text NOT NULL,
	"description_text" text,
	"content_hash" text NOT NULL,
	"short_id" text NOT NULL,
	"url_slug" text NOT NULL,
	"first_seen_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"last_changed_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone,
	"reposted_from_id" uuid,
	"normalization_status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "questions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"text_hash" text NOT NULL,
	"text" text NOT NULL,
	"source" text NOT NULL,
	"knockout_type" text,
	"condition" jsonb,
	"confidence" real,
	"status" text DEFAULT 'pending' NOT NULL,
	"taxonomy_version" text NOT NULL,
	"prompt_version" text,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"classified_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "rejections" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"posting_id" uuid,
	"company_name" text NOT NULL,
	"role_title" text NOT NULL,
	"applied_at" timestamp with time zone,
	"rejected_at" timestamp with time zone NOT NULL,
	"mechanism" text NOT NULL,
	"evidence" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY NOT NULL,
	"email" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "answer_profiles" ADD CONSTRAINT "answer_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checks" ADD CONSTRAINT "checks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "checks" ADD CONSTRAINT "checks_posting_id_postings_id_fk" FOREIGN KEY ("posting_id") REFERENCES "public"."postings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbound_emails" ADD CONSTRAINT "inbound_emails_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "llm_usage" ADD CONSTRAINT "llm_usage_job_run_id_job_runs_id_fk" FOREIGN KEY ("job_run_id") REFERENCES "public"."job_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_events" ADD CONSTRAINT "posting_events_posting_id_postings_id_fk" FOREIGN KEY ("posting_id") REFERENCES "public"."postings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_questions" ADD CONSTRAINT "posting_questions_posting_id_postings_id_fk" FOREIGN KEY ("posting_id") REFERENCES "public"."postings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posting_questions" ADD CONSTRAINT "posting_questions_question_id_questions_id_fk" FOREIGN KEY ("question_id") REFERENCES "public"."questions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "postings" ADD CONSTRAINT "postings_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "postings" ADD CONSTRAINT "postings_reposted_from_id_postings_id_fk" FOREIGN KEY ("reposted_from_id") REFERENCES "public"."postings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejections" ADD CONSTRAINT "rejections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rejections" ADD CONSTRAINT "rejections_posting_id_postings_id_fk" FOREIGN KEY ("posting_id") REFERENCES "public"."postings"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "checks_user_id_created_at_idx" ON "checks" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "checks_posting_id_idx" ON "checks" USING btree ("posting_id");--> statement-breakpoint
CREATE UNIQUE INDEX "companies_ats_board_slug_key" ON "companies" USING btree ("ats","board_slug");--> statement-breakpoint
CREATE INDEX "inbound_emails_user_id_received_at_idx" ON "inbound_emails" USING btree ("user_id","received_at");--> statement-breakpoint
CREATE INDEX "job_runs_kind_started_at_idx" ON "job_runs" USING btree ("kind","started_at");--> statement-breakpoint
CREATE INDEX "llm_usage_at_idx" ON "llm_usage" USING btree ("at");--> statement-breakpoint
CREATE INDEX "llm_usage_job_run_id_idx" ON "llm_usage" USING btree ("job_run_id");--> statement-breakpoint
CREATE INDEX "posting_events_posting_id_occurred_at_idx" ON "posting_events" USING btree ("posting_id","occurred_at");--> statement-breakpoint
CREATE INDEX "posting_questions_question_id_idx" ON "posting_questions" USING btree ("question_id");--> statement-breakpoint
CREATE UNIQUE INDEX "postings_identity_key" ON "postings" USING btree ("ats","board_slug","external_job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "postings_short_id_key" ON "postings" USING btree ("short_id");--> statement-breakpoint
CREATE UNIQUE INDEX "postings_url_slug_key" ON "postings" USING btree ("url_slug");--> statement-breakpoint
CREATE INDEX "postings_closed_at_idx" ON "postings" USING btree ("closed_at");--> statement-breakpoint
CREATE INDEX "postings_company_id_idx" ON "postings" USING btree ("company_id");--> statement-breakpoint
CREATE INDEX "postings_it_track_idx" ON "postings" USING btree ("it_track");--> statement-breakpoint
CREATE INDEX "postings_reposted_from_id_idx" ON "postings" USING btree ("reposted_from_id");--> statement-breakpoint
CREATE UNIQUE INDEX "questions_text_hash_source_taxonomy_key" ON "questions" USING btree ("text_hash","source","taxonomy_version");--> statement-breakpoint
CREATE INDEX "rejections_user_id_rejected_at_idx" ON "rejections" USING btree ("user_id","rejected_at");--> statement-breakpoint
CREATE INDEX "rejections_posting_id_idx" ON "rejections" USING btree ("posting_id");--> statement-breakpoint
CREATE UNIQUE INDEX "users_email_lower_key" ON "users" USING btree (lower("email"));