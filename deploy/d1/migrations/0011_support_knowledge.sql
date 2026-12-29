CREATE TABLE "support_articles" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "slug" TEXT NOT NULL UNIQUE,
  "title" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'DRAFT',
  "version" INTEGER NOT NULL DEFAULT 1,
  "updated_by" TEXT NOT NULL,
  "published_at" TEXT,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  "updated_at" TEXT NOT NULL
);

CREATE TABLE "support_article_feedback" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "article_id" TEXT NOT NULL REFERENCES "support_articles" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "user_id" TEXT NOT NULL REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "helpful" BOOLEAN NOT NULL,
  "updated_at" TEXT NOT NULL,
  UNIQUE ("article_id", "user_id")
);

CREATE INDEX "support_articles_status_category_id_idx" ON "support_articles" ("status", "category", "id");

INSERT INTO _zynclick_revision (table_name, revision) VALUES ('support_articles', 0), ('support_article_feedback', 0);

CREATE TRIGGER zynclick_support_articles_insert AFTER INSERT ON "support_articles" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_articles';
END;

CREATE TRIGGER zynclick_support_articles_update AFTER UPDATE ON "support_articles" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_articles';
END;

CREATE TRIGGER zynclick_support_articles_delete AFTER DELETE ON "support_articles" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_articles';
END;

CREATE TRIGGER zynclick_support_article_feedback_insert AFTER INSERT ON "support_article_feedback" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_article_feedback';
END;

CREATE TRIGGER zynclick_support_article_feedback_update AFTER UPDATE ON "support_article_feedback" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_article_feedback';
END;

CREATE TRIGGER zynclick_support_article_feedback_delete AFTER DELETE ON "support_article_feedback" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_article_feedback';
END;
