CREATE TABLE "support_article_revisions" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "article_id" TEXT NOT NULL REFERENCES "support_articles" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "version" INTEGER NOT NULL,
  "title" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "updated_by" TEXT NOT NULL,
  "created_at" TEXT NOT NULL,
  UNIQUE ("article_id", "version")
);

INSERT INTO support_article_revisions (id, article_id, version, title, category, body, status, updated_by, created_at)
SELECT id || ':' || version, id, version, title, category, body, status, updated_by, updated_at FROM support_articles;

INSERT INTO _zynclick_revision (table_name, revision) VALUES ('support_article_revisions', 0);

CREATE TRIGGER zynclick_support_article_revisions_insert AFTER INSERT ON "support_article_revisions" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_article_revisions';
END;

CREATE TRIGGER zynclick_support_article_revisions_update AFTER UPDATE ON "support_article_revisions" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_article_revisions';
END;

CREATE TRIGGER zynclick_support_article_revisions_delete AFTER DELETE ON "support_article_revisions" BEGIN
  UPDATE _zynclick_revision SET revision = revision + 1 WHERE table_name = 'support_article_revisions';
END;

CREATE TRIGGER support_article_revision_created AFTER INSERT ON "support_articles" BEGIN
  INSERT INTO support_article_revisions (id, article_id, version, title, category, body, status, updated_by, created_at)
  VALUES (NEW.id || ':' || NEW.version, NEW.id, NEW.version, NEW.title, NEW.category, NEW.body, NEW.status, NEW.updated_by, NEW.updated_at);
END;

CREATE TRIGGER support_article_revision_updated AFTER UPDATE ON "support_articles" BEGIN
  INSERT INTO support_article_revisions (id, article_id, version, title, category, body, status, updated_by, created_at)
  VALUES (NEW.id || ':' || NEW.version, NEW.id, NEW.version, NEW.title, NEW.category, NEW.body, NEW.status, NEW.updated_by, NEW.updated_at);
END;
