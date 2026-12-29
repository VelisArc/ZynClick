-- Apply after the preceding schema migrations and a verified backup.
BEGIN;
CREATE TABLE "support_articles" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "slug" TEXT NOT NULL UNIQUE,
  "title" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_by" TEXT NOT NULL,
  "published_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL
);
CREATE TABLE "support_article_feedback" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "article_id" TEXT NOT NULL REFERENCES "support_articles"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "helpful" BOOLEAN NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL,
  UNIQUE ("article_id", "user_id")
);
CREATE INDEX "support_articles_status_category_id_idx" ON "support_articles" ("status", "category", "id");
COMMIT;
