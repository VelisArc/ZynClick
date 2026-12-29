-- Scoped, revocable server-side conversion credentials.
CREATE TABLE "conversion_keys" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "user_id" TEXT NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" TEXT NOT NULL,
  "secret_hash" TEXT NOT NULL,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  "expires_at" TEXT NOT NULL,
  "revoked_at" TEXT
);

CREATE INDEX "conversion_keys_user_id_created_at_idx" ON "conversion_keys" ("user_id", "created_at");

INSERT INTO _zynclick_revision (table_name, revision) VALUES ('conversion_keys', 0);

CREATE TRIGGER zynclick_conversion_keys_insert AFTER INSERT ON "conversion_keys" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'conversion_keys';
END;

CREATE TRIGGER zynclick_conversion_keys_update AFTER UPDATE ON "conversion_keys" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'conversion_keys';
END;

CREATE TRIGGER zynclick_conversion_keys_delete AFTER DELETE ON "conversion_keys" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'conversion_keys';
END;
