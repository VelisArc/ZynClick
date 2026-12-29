BEGIN;
CREATE TABLE IF NOT EXISTS support_article_revisions (
  id TEXT PRIMARY KEY,
  article_id TEXT NOT NULL REFERENCES support_articles(id) ON DELETE CASCADE ON UPDATE CASCADE,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL,
  updated_by TEXT NOT NULL,
  created_at TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS support_article_revisions_article_id_version_key ON support_article_revisions(article_id, version);
INSERT INTO support_article_revisions (id, article_id, version, title, category, body, status, updated_by, created_at)
SELECT id || ':' || version, id, version, title, category, body, status, updated_by, updated_at FROM support_articles
ON CONFLICT (article_id, version) DO NOTHING;
CREATE OR REPLACE FUNCTION zynclick_record_support_article_revision() RETURNS trigger AS $$
BEGIN
  INSERT INTO support_article_revisions (id, article_id, version, title, category, body, status, updated_by, created_at)
  VALUES (NEW.id || ':' || NEW.version, NEW.id, NEW.version, NEW.title, NEW.category, NEW.body, NEW.status, NEW.updated_by, NEW.updated_at);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS support_article_revision_record ON support_articles;
CREATE TRIGGER support_article_revision_record AFTER INSERT OR UPDATE ON support_articles
FOR EACH ROW EXECUTE FUNCTION zynclick_record_support_article_revision();
COMMIT;
