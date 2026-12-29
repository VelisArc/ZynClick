BEGIN;
ALTER TABLE "campaigns" ADD COLUMN "frequency_policy" TEXT;
COMMIT;
