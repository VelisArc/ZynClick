BEGIN;
ALTER TABLE "campaigns" ADD COLUMN "inventory_domain_policy" TEXT;
COMMIT;
