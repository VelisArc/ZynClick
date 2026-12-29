BEGIN;
CREATE TABLE IF NOT EXISTS campaign_alert_rules (
  id TEXT PRIMARY KEY,
  campaign_id TEXT NOT NULL REFERENCES campaigns(id) ON DELETE CASCADE ON UPDATE CASCADE,
  kind TEXT NOT NULL,
  threshold DOUBLE PRECISION,
  window_days INTEGER NOT NULL,
  min_impressions INTEGER NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP(3) NOT NULL
);
CREATE TABLE IF NOT EXISTS campaign_alert_events (
  id TEXT PRIMARY KEY,
  rule_id TEXT NOT NULL REFERENCES campaign_alert_rules(id) ON DELETE CASCADE ON UPDATE CASCADE,
  day_key TEXT NOT NULL,
  observed DOUBLE PRECISION NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  read_at TIMESTAMP(3)
);
CREATE UNIQUE INDEX IF NOT EXISTS campaign_alert_rules_campaign_id_kind_key ON campaign_alert_rules(campaign_id, kind);
CREATE INDEX IF NOT EXISTS campaign_alert_rules_enabled_id_idx ON campaign_alert_rules(enabled, id);
CREATE UNIQUE INDEX IF NOT EXISTS campaign_alert_events_rule_id_day_key_key ON campaign_alert_events(rule_id, day_key);
CREATE INDEX IF NOT EXISTS campaign_alert_events_rule_id_created_at_idx ON campaign_alert_events(rule_id, created_at);
COMMIT;
