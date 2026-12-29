ALTER TABLE campaigns ADD COLUMN daily_spend_limit REAL;

ALTER TABLE campaigns ADD COLUMN daily_spend_day TEXT;

ALTER TABLE campaigns ADD COLUMN daily_spend_amount REAL NOT NULL DEFAULT 0;
