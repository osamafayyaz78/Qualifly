-- Runtime switches (Spec 00 §6.2). Re-running is harmless: existing values are kept.
INSERT INTO "settings" ("key", "value") VALUES
  ('sources.greenhouse.enabled', 'true'::jsonb),
  ('sources.lever.enabled', 'true'::jsonb),
  ('sources.ashby.enabled', 'true'::jsonb),
  ('sources.workable.enabled', 'true'::jsonb),
  ('llm.paused', 'false'::jsonb),
  ('llm.monthly_cap_usd', '10'::jsonb),
  ('llm.confidence_threshold', '0.7'::jsonb)
ON CONFLICT ("key") DO NOTHING;
