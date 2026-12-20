-- D41 (Spec 02 §8.2): the live eval's calibration picked 0.55, the lowest threshold that keeps >= 95% accepted
-- accuracy. Production was already set by hand on 20 Dec 2026; this keeps fresh and dev databases in line.
-- Only the seeded default is replaced, so a value someone has tuned since is kept.
UPDATE settings SET value = '0.55'::jsonb
WHERE key = 'llm.confidence_threshold' AND value = '0.7'::jsonb;
