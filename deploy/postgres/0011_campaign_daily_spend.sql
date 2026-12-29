BEGIN;
ALTER TABLE "campaigns" ADD COLUMN "daily_spend_limit" DOUBLE PRECISION;
ALTER TABLE "campaigns" ADD COLUMN "daily_spend_day" TEXT;
ALTER TABLE "campaigns" ADD COLUMN "daily_spend_amount" DOUBLE PRECISION NOT NULL DEFAULT 0;
COMMIT;
