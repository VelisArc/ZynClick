-- PostgreSQL. Apply after the conversion attribution schema is present.
BEGIN;
CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE,
  url TEXT NOT NULL,
  secret_ciphertext TEXT NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP(3) NOT NULL
);
CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id TEXT PRIMARY KEY,
  endpoint_id TEXT NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE ON UPDATE CASCADE,
  conversion_id TEXT NOT NULL REFERENCES conversions(id) ON DELETE CASCADE ON UPDATE CASCADE,
  status TEXT NOT NULL DEFAULT 'PENDING',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMP(3),
  lease_token TEXT,
  lease_until TIMESTAMP(3),
  last_error TEXT,
  delivered_at TIMESTAMP(3),
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS webhook_deliveries_endpoint_id_conversion_id_key ON webhook_deliveries(endpoint_id, conversion_id);
CREATE INDEX IF NOT EXISTS webhook_deliveries_status_next_attempt_at_idx ON webhook_deliveries(status, next_attempt_at);
CREATE INDEX IF NOT EXISTS webhook_deliveries_endpoint_id_created_at_idx ON webhook_deliveries(endpoint_id, created_at);
CREATE OR REPLACE FUNCTION zynclick_enqueue_conversion_webhook() RETURNS trigger AS $$
BEGIN
  INSERT INTO webhook_deliveries (id, endpoint_id, conversion_id)
  SELECT NEW.id || ':' || e.id, e.id, NEW.id FROM webhook_endpoints e
  JOIN campaigns c ON c.advertiser_id = e.user_id
  WHERE c.id = NEW.campaign_id AND e.enabled = TRUE;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS zynclick_conversion_webhook ON conversions;
CREATE TRIGGER zynclick_conversion_webhook AFTER INSERT ON conversions
FOR EACH ROW EXECUTE FUNCTION zynclick_enqueue_conversion_webhook();
COMMIT;
