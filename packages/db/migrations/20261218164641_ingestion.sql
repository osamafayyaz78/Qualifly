ALTER TABLE "postings" ADD COLUMN "department" text;--> statement-breakpoint
ALTER TABLE "postings" ADD COLUMN "employment_type" text;--> statement-breakpoint
ALTER TABLE "questions" ADD COLUMN "field_type" text;--> statement-breakpoint
ALTER TABLE "questions" ADD COLUMN "options" jsonb;