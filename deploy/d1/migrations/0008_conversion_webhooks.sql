CREATE TABLE "webhook_endpoints" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL UNIQUE REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "url" TEXT NOT NULL,
  "secret_ciphertext" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT 1,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  "updated_at" TEXT NOT NULL
);

CREATE TABLE "webhook_deliveries" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "endpoint_id" TEXT NOT NULL REFERENCES "webhook_endpoints" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "conversion_id" TEXT NOT NULL REFERENCES "conversions" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "next_attempt_at" TEXT,
  "lease_token" TEXT,
  "lease_until" TEXT,
  "last_error" TEXT,
  "delivered_at" TEXT,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE ("endpoint_id", "conversion_id")
);

CREATE INDEX "webhook_deliveries_status_next_attempt_at_idx" ON "webhook_deliveries" ("status", "next_attempt_at");

CREATE INDEX "webhook_deliveries_endpoint_id_created_at_idx" ON "webhook_deliveries" ("endpoint_id", "created_at");

INSERT INTO _zynclick_revision (table_name, revision) VALUES ('webhook_endpoints', 0), ('webhook_deliveries', 0);

CREATE TRIGGER zynclick_webhook_endpoints_insert AFTER INSERT ON "webhook_endpoints" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'webhook_endpoints';
END;

CREATE TRIGGER zynclick_webhook_endpoints_update AFTER UPDATE ON "webhook_endpoints" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'webhook_endpoints';
END;

CREATE TRIGGER zynclick_webhook_endpoints_delete AFTER DELETE ON "webhook_endpoints" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'webhook_endpoints';
END;

CREATE TRIGGER zynclick_webhook_deliveries_insert AFTER INSERT ON "webhook_deliveries" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'webhook_deliveries';
END;

CREATE TRIGGER zynclick_webhook_deliveries_update AFTER UPDATE ON "webhook_deliveries" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'webhook_deliveries';
END;

CREATE TRIGGER zynclick_webhook_deliveries_delete AFTER DELETE ON "webhook_deliveries" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'webhook_deliveries';
END;

CREATE TRIGGER zynclick_conversion_webhook AFTER INSERT ON "conversions" BEGIN
  INSERT INTO webhook_deliveries (id, endpoint_id, conversion_id)
  SELECT NEW.id || ':' || e.id, e.id, NEW.id FROM webhook_endpoints e
  JOIN campaigns c ON c.advertiser_id = e.user_id
  WHERE c.id = NEW.campaign_id AND e.enabled = 1;
END;
