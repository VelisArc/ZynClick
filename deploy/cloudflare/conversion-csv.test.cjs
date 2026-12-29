const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseConversionCsv } = require('../../legacy-frontend/conversion-csv.js');

test('parses reordered headers, BOM, quoted fields and CRLF', () => {
  const rows = parseConversionCsv('\uFEFFexternalId,valueMinor,clickId,campaignId\r\n"order:1",12500,click,campaign\r\n');
  assert.deepEqual(rows, [{ campaignId: 'campaign', clickId: 'click', externalId: 'order:1', valueMinor: 12500 }]);
});

test('rejects malformed, duplicate and unsafe conversion rows', () => {
  const header = 'campaignId,clickId,externalId,valueMinor\n';
  for (const body of ['p,c,o,-1', 'p,c,o,1.2', 'p,c,o,2147483648', 'p,c,o,1\np,d,o,2',
    'p,c,"unclosed,1', 'p,c,o,1,extra', 'p,c,"=formula",1', 'p,c,"a\nb",1']) {
    assert.throws(() => parseConversionCsv(header + body), body);
  }
  assert.throws(() => parseConversionCsv('campaignId,campaignId,externalId,valueMinor\np,c,o,1'));
  assert.throws(() => parseConversionCsv(header + 'p,c,o,1\n'.repeat(10001)));
});
