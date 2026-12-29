-- Back up the database and verify the preceding schema before applying.
BEGIN;

ALTER TABLE "campaigns" ADD COLUMN "conversion_tracking_since" TIMESTAMP(3);

CREATE TABLE "conversions" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "campaign_id" TEXT NOT NULL REFERENCES "campaigns" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "click_id" TEXT NOT NULL REFERENCES "clicks" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "external_id" TEXT NOT NULL,
  "value_minor" INTEGER NOT NULL CHECK ("value_minor" >= 0),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "conversions_campaign_id_external_id_key" ON "conversions" ("campaign_id", "external_id");
CREATE INDEX "conversions_campaign_id_created_at_id_idx" ON "conversions" ("campaign_id", "created_at", "id");
CREATE INDEX "conversions_click_id_idx" ON "conversions" ("click_id");

COMMIT;
