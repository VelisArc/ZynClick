CREATE TABLE "campaign_alert_rules" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "campaign_id" TEXT NOT NULL REFERENCES "campaigns" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "kind" TEXT NOT NULL,
  "threshold" REAL,
  "window_days" INTEGER NOT NULL,
  "min_impressions" INTEGER NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT 1,
  "version" INTEGER NOT NULL DEFAULT 1,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  "updated_at" TEXT NOT NULL,
  UNIQUE ("campaign_id", "kind")
);

CREATE TABLE "campaign_alert_events" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "rule_id" TEXT NOT NULL REFERENCES "campaign_alert_rules" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "day_key" TEXT NOT NULL,
  "observed" REAL NOT NULL,
  "message" TEXT NOT NULL,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  "read_at" TEXT,
  UNIQUE ("rule_id", "day_key")
);

CREATE INDEX "campaign_alert_rules_enabled_id_idx" ON "campaign_alert_rules" ("enabled", "id");

CREATE INDEX "campaign_alert_events_rule_id_created_at_idx" ON "campaign_alert_events" ("rule_id", "created_at");

INSERT INTO _zynclick_revision (table_name, revision) VALUES ('campaign_alert_rules', 0), ('campaign_alert_events', 0);

CREATE TRIGGER zynclick_campaign_alert_rules_insert AFTER INSERT ON "campaign_alert_rules" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'campaign_alert_rules';
END;

CREATE TRIGGER zynclick_campaign_alert_rules_update AFTER UPDATE ON "campaign_alert_rules" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'campaign_alert_rules';
END;

CREATE TRIGGER zynclick_campaign_alert_rules_delete AFTER DELETE ON "campaign_alert_rules" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'campaign_alert_rules';
END;

CREATE TRIGGER zynclick_campaign_alert_events_insert AFTER INSERT ON "campaign_alert_events" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'campaign_alert_events';
END;

CREATE TRIGGER zynclick_campaign_alert_events_update AFTER UPDATE ON "campaign_alert_events" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'campaign_alert_events';
END;

CREATE TRIGGER zynclick_campaign_alert_events_delete AFTER DELETE ON "campaign_alert_events" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'campaign_alert_events';
END;
