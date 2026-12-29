const { randomUUID } = require('node:crypto');

// D1 stores historical timestamps as both ISO text and epoch milliseconds.
function dateValue(column) {
  return `(CASE WHEN typeof(${column}) IN ('integer','real')
    OR (typeof(${column}) = 'text' AND length(${column}) = 13 AND ${column} NOT GLOB '*[^0-9]*')
    THEN julianday(CAST(${column} AS REAL) / 1000.0, 'unixepoch') ELSE julianday(${column}) END)`;
}

function insertConversion(id, ownerId, input, now, cutoff) {
  return { sql: `INSERT INTO conversions (id, campaign_id, click_id, external_id, value_minor, created_at)
      SELECT ?, c.campaign_id, c.id, ?, ?, ? FROM clicks c JOIN campaigns p ON p.id = c.campaign_id
      WHERE p.id = ? AND p.advertiser_id = ? AND c.id = ?
        AND p.conversion_tracking_since IS NOT NULL
        AND ${dateValue('c.created_at')} >= ${dateValue('p.conversion_tracking_since')}
        AND ${dateValue('c.created_at')} BETWEEN julianday(?) AND julianday(?)
      ON CONFLICT(campaign_id, external_id) DO NOTHING`,
    params: [id, input.externalId, input.valueMinor, now, input.campaignId, ownerId, input.clickId, cutoff, now] };
}

async function recordD1Conversion(batch, ownerId, input, now, cutoff) {
  const id = randomUUID();
  const run = (sql, params) => ({ sql, params });
  const [, campaigns, rows] = await batch([
    insertConversion(id, ownerId, input, now, cutoff),
    run('SELECT id FROM campaigns WHERE id = ? AND advertiser_id = ?', [input.campaignId, ownerId]),
    run(`SELECT v.id, v.click_id, v.external_id, v.value_minor, v.created_at
      FROM conversions v JOIN campaigns p ON p.id = v.campaign_id
      WHERE v.campaign_id = ? AND v.external_id = ? AND p.advertiser_id = ?`,
      [input.campaignId, input.externalId, ownerId]),
  ]);
  return { owned: campaigns.length > 0, created: rows[0]?.id === id, conversion: rows[0] || null };
}

async function recordD1ConversionBatch(batch, ownerId, inputs, now, cutoff) {
  const entries = inputs.map(input => ({ ...input, id: input.id || randomUUID() }));
  const requested = JSON.stringify(entries);
  const result = await batch([
    ...entries.map(entry => insertConversion(entry.id, ownerId, entry, now, cutoff)),
    { sql: `SELECT id FROM campaigns WHERE advertiser_id = ? AND id IN
      (SELECT json_extract(value, '$.campaignId') FROM json_each(?))`, params: [ownerId, requested] },
    { sql: `SELECT DISTINCT v.id, v.campaign_id, v.click_id, v.external_id, v.value_minor, v.created_at
      FROM json_each(?) r JOIN conversions v ON v.campaign_id = json_extract(r.value, '$.campaignId')
        AND v.external_id = json_extract(r.value, '$.externalId')
      JOIN campaigns p ON p.id = v.campaign_id WHERE p.advertiser_id = ?`, params: [requested, ownerId] },
  ]);
  return { entries, campaigns: result[result.length - 2], conversions: result[result.length - 1] };
}

module.exports = { recordD1Conversion, recordD1ConversionBatch };
