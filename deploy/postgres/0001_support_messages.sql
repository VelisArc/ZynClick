-- Apply to the existing PostgreSQL schema before deploying the support conversation API.
BEGIN;
CREATE TABLE IF NOT EXISTS "support_messages" (
  "id" TEXT PRIMARY KEY,
  "ticket_id" TEXT NOT NULL REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "sender_id" TEXT REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "sender_role" "Role" NOT NULL,
  "body" TEXT NOT NULL,
  "request_key" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS "support_messages_ticket_id_request_key_key" ON "support_messages" ("ticket_id", "request_key");
CREATE INDEX IF NOT EXISTS "support_messages_ticket_id_created_at_id_idx" ON "support_messages" ("ticket_id", "created_at", "id");
CREATE INDEX IF NOT EXISTS "support_messages_sender_id_idx" ON "support_messages" ("sender_id");
COMMIT;
