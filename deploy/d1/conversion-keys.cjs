async function issueD1ConversionKey(batch, key) {
  const [, rows] = await batch([
    { sql: `INSERT INTO conversion_keys (id, user_id, name, secret_hash, created_at, expires_at)
      SELECT ?, ?, ?, ?, ?, ? WHERE
      (SELECT COUNT(*) FROM conversion_keys WHERE user_id = ? AND revoked_at IS NULL) < 20`,
      params: [key.id, key.userId, key.name, key.hash, key.createdAt, key.expiresAt, key.userId] },
    { sql: 'SELECT id FROM conversion_keys WHERE id = ? AND user_id = ?', params: [key.id, key.userId] },
  ]);
  return rows.length > 0;
}

async function revokeD1ConversionKey(batch, userId, id, now) {
  const [, rows] = await batch([
    { sql: 'UPDATE conversion_keys SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND user_id = ?',
      params: [now, id, userId] },
    { sql: 'SELECT id FROM conversion_keys WHERE id = ? AND user_id = ?', params: [id, userId] },
  ]);
  return rows.length > 0;
}

module.exports = { issueD1ConversionKey, revokeD1ConversionKey };
