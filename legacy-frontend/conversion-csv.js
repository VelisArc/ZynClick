(() => {
  const columns = ['campaignId', 'clickId', 'externalId', 'valueMinor'];
  function parseConversionCsv(text) {
    if (typeof text !== 'string' || text.length > 2 * 1024 * 1024) throw new Error('CSV is too large.');
    text = text.replace(/^\uFEFF/, '');
    const rows = [];
    let row = [], field = '', quoted = false, closed = false;
    const finishField = () => {
      if (row.length >= columns.length) throw new Error('CSV has too many columns.');
      row.push(field); field = ''; closed = false;
    };
    const finishRow = () => {
      finishField();
      if (row.some(value => value.length)) rows.push(row);
      row = [];
      if (rows.length > 10001) throw new Error('CSV exceeds 10,000 data rows.');
    };
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (ch === '"') { quoted = false; closed = true; }
        else field += ch;
      } else if (ch === ',' ) finishField();
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        finishRow();
      } else if (ch === '"' && !field && !closed) quoted = true;
      else {
        if (closed || ch === '"') throw new Error('Invalid CSV quoting.');
        field += ch;
      }
    }
    if (quoted) throw new Error('Unclosed CSV quote.');
    if (field || row.length || closed) finishRow();
    const header = rows.shift()?.map(value => value.trim());
    if (!header || header.length !== columns.length || columns.some(name => !header.includes(name))) {
      throw new Error('CSV header must contain campaignId, clickId, externalId, valueMinor.');
    }
    if (!rows.length) throw new Error('CSV has no data rows.');
    const seen = new Set();
    return rows.map((values, index) => {
      const number = index + 2;
      if (values.length !== columns.length) throw new Error('Row ' + number + ' has an incorrect column count.');
      const item = Object.fromEntries(header.map((name, i) => [name, values[i].trim()]));
      for (const name of columns.slice(0, 3)) {
        if (!item[name] || item[name].length > 128 || /[\x00-\x1f\x7f]/.test(item[name])) {
          throw new Error('Invalid ' + name + ' on row ' + number + '.');
        }
      }
      if (!/^[a-zA-Z0-9_.:-]+$/.test(item.externalId) || !/^\d+$/.test(item.valueMinor) ||
          Number(item.valueMinor) > 2147483647) throw new Error('Invalid external ID or value on row ' + number + '.');
      const key = JSON.stringify([item.campaignId, item.externalId]);
      if (seen.has(key)) throw new Error('Duplicate campaign and external ID on row ' + number + '.');
      seen.add(key);
      return { campaignId: item.campaignId, clickId: item.clickId, externalId: item.externalId, valueMinor: Number(item.valueMinor) };
    });
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = { parseConversionCsv };
  else globalThis.ZynConversionCsv = { parseConversionCsv };
})();
