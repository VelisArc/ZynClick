const { randomUUID } = require('node:crypto');

// One atomic D1 batch avoids loading the support tables into a transaction snapshot.
async function postD1SupportMessage(batch, ticketId, viewer, body, requestKey) {
  const id = randomUUID();
  const now = new Date().toISOString();
  const admin = viewer.role === 'ADMIN' ? 1 : 0;
  const run = (sql, params) => ({ sql, params });
  const [,, messages, tickets] = await batch([
    run(`INSERT INTO support_messages (id, ticket_id, sender_id, sender_role, body, request_key, created_at)
      SELECT ?, t.id, ?, ?, ?, ?, ? FROM support_tickets t
      WHERE t.id = ? AND (? = 1 OR t.user_id = ?) AND t.status <> 'CLOSED'
      ON CONFLICT(ticket_id, request_key) DO NOTHING`, [id, viewer.id, viewer.role, body, requestKey, now, ticketId, admin, viewer.id]),
    run(`UPDATE support_tickets SET
      status = CASE WHEN ? = 0 AND status = 'RESOLVED' THEN 'OPEN'
                    WHEN ? = 1 AND status = 'OPEN' THEN 'IN_REVIEW' ELSE status END,
      closed_at = CASE WHEN ? = 0 AND status = 'RESOLVED' THEN NULL ELSE closed_at END,
      updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM support_messages WHERE id = ?)`,
      [admin, admin, admin, now, ticketId, id]),
    run(`SELECT m.id, m.sender_id, m.sender_role, m.body, m.created_at FROM support_messages m
      JOIN support_tickets t ON t.id = m.ticket_id
      WHERE t.id = ? AND m.request_key = ? AND (? = 1 OR t.user_id = ?)`, [ticketId, requestKey, admin, viewer.id]),
    run('SELECT id, status FROM support_tickets WHERE id = ? AND (? = 1 OR user_id = ?)', [ticketId, admin, viewer.id]),
  ]);
  if (!tickets.length) return { error: 'not_found' };
  if (!messages.length) return { error: 'closed' };
  const message = messages[0];
  if (message.sender_id !== viewer.id || message.body !== body) return { error: 'key_conflict' };
  return { created: message.id === id, message: { id: message.id, sender_role: message.sender_role, body: message.body, created_at: message.created_at } };
}

module.exports = { postD1SupportMessage };
