-- Public support conversation replies.
CREATE TABLE "support_messages" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "ticket_id" TEXT NOT NULL,
  "sender_id" TEXT,
  "sender_role" TEXT NOT NULL CHECK ("sender_role" IN ('ADMIN', 'ADVERTISER', 'PUBLISHER')),
  "body" TEXT NOT NULL,
  "request_key" TEXT NOT NULL,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  FOREIGN KEY ("ticket_id") REFERENCES "support_tickets" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY ("sender_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "support_messages_ticket_id_request_key_key" ON "support_messages" ("ticket_id", "request_key");

CREATE INDEX "support_messages_ticket_id_created_at_id_idx" ON "support_messages" ("ticket_id", "created_at", "id");

CREATE INDEX "support_messages_sender_id_idx" ON "support_messages" ("sender_id");

INSERT INTO _zynclick_revision (table_name, revision) VALUES ('support_messages', 0);

CREATE TRIGGER zynclick_support_messages_insert AFTER INSERT ON "support_messages" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_messages';
END;

CREATE TRIGGER zynclick_support_messages_update AFTER UPDATE ON "support_messages" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_messages';
END;

CREATE TRIGGER zynclick_support_messages_delete AFTER DELETE ON "support_messages" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_messages';
END;
