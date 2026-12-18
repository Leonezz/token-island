-- Token Island cloud schema v3: per-project daily rollups inside `days` and `device_days`.

ALTER TABLE days ADD COLUMN projects_json TEXT;
--> statement-breakpoint
ALTER TABLE device_days ADD COLUMN projects_json TEXT;
--> statement-breakpoint
UPDATE meta SET value = '3', updated_at = 0 WHERE key = 'schema_version';
