const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const applyTestMigrations = require('./test-support/apply-migrations.cjs');

test('article revisions capture changes and restore without losing history', () => {
  const db = new DatabaseSync(':memory:');
  try {
    applyTestMigrations(db);
    db.exec(`INSERT INTO users(id,email,password_hash,updated_at) VALUES ('u','u@example.com','hash','2026-01-01');
      INSERT INTO support_articles(id,slug,title,category,body,updated_by,updated_at)
      VALUES ('a','first','First title','GENERAL','First article body','u','2026-01-01');
      UPDATE support_articles SET title = 'Published title', status = 'PUBLISHED', version = 2,
        updated_at = '2026-01-02' WHERE id = 'a';`);
    const original = db.prepare('SELECT * FROM support_article_revisions WHERE article_id = ? AND version = ?').get('a', 1);
    db.prepare(`UPDATE support_articles SET title = ?, category = ?, body = ?, status = ?,
      version = version + 1, updated_at = ? WHERE id = ? AND version = ?`)
      .run(original.title, original.category, original.body, original.status, '2026-01-03', 'a', 2);
    const versions = db.prepare('SELECT version, title FROM support_article_revisions WHERE article_id = ? ORDER BY version').all('a');
    assert.deepEqual(versions.map(row => [row.version, row.title]), [[1, 'First title'], [2, 'Published title'], [3, 'First title']]);
    assert.throws(() => db.exec("UPDATE support_articles SET title = 'Unversioned' WHERE id = 'a'"));
    assert.equal(db.prepare('SELECT title FROM support_articles WHERE id = ?').get('a').title, 'First title');
  } finally { db.close(); }
});
