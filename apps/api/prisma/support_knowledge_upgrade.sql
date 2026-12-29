BEGIN;
CREATE TABLE IF NOT EXISTS support_articles (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  category TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'DRAFT',
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT NOT NULL,
  published_at TIMESTAMP(3),
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP(3) NOT NULL
);
CREATE TABLE IF NOT EXISTS support_article_feedback (
  id TEXT PRIMARY KEY,
  article_id TEXT NOT NULL REFERENCES support_articles(id) ON DELETE CASCADE ON UPDATE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE,
  helpful BOOLEAN NOT NULL,
  updated_at TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS support_article_feedback_article_id_user_id_key ON support_article_feedback(article_id, user_id);
CREATE INDEX IF NOT EXISTS support_articles_status_category_id_idx ON support_articles(status, category, id);
COMMIT;
