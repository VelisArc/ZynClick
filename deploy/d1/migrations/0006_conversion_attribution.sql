-- Opt-in advertiser conversion attribution.
ALTER TABLE "campaigns" ADD COLUMN "conversion_tracking_since" TEXT;

CREATE TABLE "conversions" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "campaign_id" TEXT NOT NULL,
  "click_id" TEXT NOT NULL,
  "external_id" TEXT NOT NULL,
  "value_minor" INTEGER NOT NULL CHECK ("value_minor" >= 0 AND "value_minor" <= 2147483647),
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY ("campaign_id") REFERENCES "campaigns" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("click_id") REFERENCES "clicks" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "conversions_campaign_id_external_id_key" ON "conversions" ("campaign_id", "external_id");

CREATE INDEX "conversions_campaign_id_created_at_id_idx" ON "conversions" ("campaign_id", "created_at", "id");

CREATE INDEX "conversions_click_id_idx" ON "conversions" ("click_id");

INSERT INTO _zynclick_revision (table_name, revision) VALUES ('conversions', 0);

CREATE TRIGGER zynclick_conversions_insert AFTER INSERT ON "conversions" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'conversions';
END;

CREATE TRIGGER zynclick_conversions_update AFTER UPDATE ON "conversions" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'conversions';
END;

CREATE TRIGGER zynclick_conversions_delete AFTER DELETE ON "conversions" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'conversions';
END;
