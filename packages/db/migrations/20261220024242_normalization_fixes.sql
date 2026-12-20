ALTER TABLE "postings" ADD COLUMN "normalization_attempted_at" timestamp with time zone;--> statement-breakpoint
-- D36 (hand-written): lower the monthly LLM cap from $10 to $8 so live evals, whose spend is not in llm_usage, stay
-- inside the $10 prepaid credit. A value someone already changed is kept.
UPDATE "settings" SET "value" = '8'::jsonb, "updated_at" = now()
WHERE "key" = 'llm.monthly_cap_usd' AND "value" = '10'::jsonb;
