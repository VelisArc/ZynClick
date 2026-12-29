# Support knowledge base

Signed-in users can search published articles from the help center in Settings and submit one editable helpfulness vote per article. Administrators manage articles from the support ticket queue.

New articles begin as drafts. Publishing makes the current content visible immediately. Editing a published article updates the live content on save. Archiving removes it from user search and reads. Every save creates an immutable revision. Restoring copies the selected revision's content into a new version while preserving the current publication status. The editor uses version checks to prevent overwriting another administrator's changes.

The authenticated API uses `/api/support/knowledge` for search, article reads and feedback. Admin management is under `/api/admin/support/knowledge`, with `/:id/history` and `/:id/restore` for version history. Search supports `search`, `category`, `limit` and `after`.

## Deployment

D1 runs migrations `0011_support_knowledge.sql` and `0012_support_knowledge_history.sql` through the existing migration runner. PostgreSQL requires `deploy/postgres/0009_support_knowledge.sql` followed by `deploy/postgres/0010_support_knowledge_history.sql`. The history trigger is required before writes are enabled. Regenerate Prisma clients after schema changes.
