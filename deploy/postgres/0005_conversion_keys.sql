-- Back up and review before applying.
BEGIN;
CREATE TABLE "conversion_keys" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "user_id" TEXT NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" TEXT NOT NULL,
  "secret_hash" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "revoked_at" TIMESTAMP(3)
);
CREATE INDEX "conversion_keys_user_id_created_at_idx" ON "conversion_keys" ("user_id", "created_at");
COMMIT;
