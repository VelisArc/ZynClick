// Exercise the real D1 worker without making an outbound network request.
const assert = require('node:assert/strict');
const { deliverConversionWebhooks } = require('../../../apps/api/dist/services/conversion-webhook.service');
const prisma = require('../../../apps/api/dist/lib/prisma').default;

(async () => {
  const result = await deliverConversionWebhooks({
    send: async (url, secret, id, body) => {
      assert.equal(url, 'https://1.1.1.1/');
      assert.equal(secret, process.env.ZYNCLICK_TEST_WEBHOOK_SECRET);
      const event = JSON.parse(body);
      assert.equal(event.id, id);
      assert.equal(event.type, 'conversion.created');
      assert.equal(event.data.currency, 'INR');
      return Number(process.env.ZYNCLICK_TEST_WEBHOOK_STATUS);
    },
  });
  console.log(JSON.stringify(result));
})().catch(error => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
