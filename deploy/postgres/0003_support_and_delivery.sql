-- Apply to a database at the preceding schema revision after taking a backup.
-- The release schema check must pass after this transaction.
BEGIN;

ALTER TABLE "campaigns" ADD COLUMN "delivery_schedule" TEXT;

CREATE TABLE "support_messages" (
    "id" TEXT NOT NULL,
    "ticket_id" TEXT NOT NULL,
    "sender_id" TEXT,
    "sender_role" "Role" NOT NULL,
    "body" TEXT NOT NULL,
    "request_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "support_messages_ticket_id_fkey" FOREIGN KEY ("ticket_id")
        REFERENCES "support_tickets"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "support_messages_sender_id_fkey" FOREIGN KEY ("sender_id")
        REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "support_messages_ticket_id_request_key_key"
    ON "support_messages"("ticket_id", "request_key");
CREATE INDEX "support_messages_ticket_id_created_at_id_idx"
    ON "support_messages"("ticket_id", "created_at", "id");
CREATE INDEX "support_messages_sender_id_idx" ON "support_messages"("sender_id");

COMMIT;
