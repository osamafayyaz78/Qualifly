ALTER TABLE "llm_usage" ADD COLUMN "cache_write_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "llm_usage" ADD COLUMN "cache_read_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "postings" ADD COLUMN "language" text;--> statement-breakpoint
ALTER TABLE "postings" ADD COLUMN "normalization_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "questions" ADD COLUMN "conditions" jsonb;--> statement-breakpoint
ALTER TABLE "questions" ADD COLUMN "method" text;--> statement-breakpoint
ALTER TABLE "questions" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "questions" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "questions" DROP COLUMN "condition";--> statement-breakpoint
-- Spec 02 §6.1 settings (hand-written). Re-running is harmless: existing values are kept.
INSERT INTO "settings" ("key", "value") VALUES
  ('llm.concurrency', '8'::jsonb),
  ('normalize.max_minutes', '45'::jsonb)
ON CONFLICT ("key") DO NOTHING;
