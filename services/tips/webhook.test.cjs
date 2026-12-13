'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const Stripe = require('stripe');
const { createHandler } = require(process.env.ARYA_TIP_HANDLER_PATH || './webhook.cjs');
const stripe = new Stripe('test-signature-only');
const secret = 'test-local-signing-secret';

async function fixture(fn, options = {}) {
  const logs = [];
  const server = createServer(createHandler({ secret, liveMode: true, log: line => logs.push(line), ...options }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await fn(`http://127.0.0.1:${server.address().port}/`, logs); }
  finally { await new Promise(resolve => server.close(resolve)); }
}
function event(type = 'checkout.session.completed', paymentStatus = 'paid', overrides = {}) {
  return { id: 'evt_test', livemode: true, type, data: { object: {
    payment_status: paymentStatus, metadata: { app: 'arya', purpose: 'optional_tip' },
    customer_details: { email: 'private-payer@example.invalid', address: { line1: 'PRIVATE ADDRESS' } },
  } }, ...overrides };
}
async function send(url, value, options = {}) {
  const body = JSON.stringify(value);
  const signature = stripe.webhooks.generateTestHeaderString({ payload: body, secret,
    ...(options.timestamp ? { timestamp: options.timestamp } : {}) });
  return fetch(url, { method: 'POST', headers: { 'stripe-signature': signature }, body, ...options.request });
}

test('paid and asynchronous outcomes are distinct and never disclose payer details', async () => {
  await fixture(async (url, logs) => {
    for (const [type, status, expected] of [
      ['checkout.session.completed', 'unpaid', 'pending'],
      ['checkout.session.async_payment_succeeded', 'paid', 'paid'],
      ['checkout.session.async_payment_failed', 'unpaid', 'failed'],
    ]) {
      const result = await send(url, event(type, status));
      assert.equal(result.status, 200);
      assert.equal(JSON.parse(logs.at(-1)).outcome, expected);
    }
    assert.ok(!logs.join('').includes('private-payer'));
    assert.ok(!logs.join('').includes('PRIVATE ADDRESS'));
  });
});

test('unsigned, changed, expired and wrong-mode events cannot produce a paid outcome', async () => {
  await fixture(async (url, logs) => {
    assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 400);
    assert.equal((await send(url, event(), { request: { body: '{}' } })).status, 400);
    assert.equal((await send(url, event(), { timestamp: Math.floor(Date.now() / 1000) - 600 })).status, 400);
    assert.equal((await send(url, event(undefined, undefined, { livemode: false }))).status, 400);
    assert.equal(logs.length, 0);
  });
});

test('unrelated merchant events are ignored; replay has no fulfillment side effects', async () => {
  await fixture(async (url, logs) => {
    const other = event(); other.data.object.metadata.app = 'another-product';
    assert.equal((await send(url, other)).status, 200);
    assert.equal(logs.length, 0);
    assert.equal((await send(url, event())).status, 200);
    assert.equal((await send(url, event())).status, 200);
    assert.deepEqual(logs.map(JSON.parse), [
      { event: 'arya_tip', eventId: 'evt_test', outcome: 'paid' },
      { event: 'arya_tip', eventId: 'evt_test', outcome: 'paid' },
    ]);
  });
});

test('missing configuration, unsupported methods and oversized bodies fail safely', async () => {
  await fixture(async url => assert.equal((await send(url, event())).status, 503), { secret: undefined });
  await fixture(async (url, logs) => {
    const get = await fetch(url); assert.equal(get.status, 405); assert.equal(get.headers.get('allow'), 'POST');
    assert.equal((await fetch(url, { method: 'POST', headers: { 'stripe-signature': 'bad' }, body: 'x'.repeat(512 * 1024 + 1) })).status, 413);
    assert.equal(logs.length, 0);
  });
});

// A request with no Content-Length (chunked), handed straight to the handler so the test
// does not depend on how a socket closes after an early reply.
async function direct(chunks, { fail = false } = {}) {
  const logs = [], reply = {};
  const req = { method: 'POST', headers: { 'stripe-signature': 'bad' },
    async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk; if (fail) throw new Error('socket closed'); } };
  const res = { setHeader() {}, writeHead(status) { reply.status = status; }, end(body) { reply.body = JSON.parse(body); } };
  await createHandler({ secret, liveMode: true, log: line => logs.push(line) })(req, res);
  return { ...reply, logs };
}

test('a body sent without a declared length is still capped while it streams', async () => {
  const quarter = Buffer.alloc(128 * 1024, 'x');
  const over = await direct([quarter, quarter, quarter, quarter, 'x']);
  assert.equal(over.status, 413); assert.deepEqual(over.body, { error: 'payload_too_large' });
  // Exactly at the cap the body is read in full, then refused for its signature.
  const atCap = await direct([quarter, quarter, quarter, quarter]);
  assert.equal(atCap.status, 400); assert.deepEqual(atCap.body, { error: 'invalid_signature' });
  assert.equal(over.logs.length + atCap.logs.length, 0);
});

test('a body that breaks off while it streams is refused without a log line', async () => {
  const broken = await direct(['{"id":'], { fail: true });
  assert.equal(broken.status, 400); assert.deepEqual(broken.body, { error: 'invalid_body' });
  assert.equal(broken.logs.length, 0);
});

test('signed events of another type or purpose are acknowledged and never logged as a tip', async () => {
  await fixture(async (url, logs) => {
    assert.equal((await send(url, event('payment_intent.succeeded'))).status, 200);
    const otherPurpose = event(); otherPurpose.data.object.metadata.purpose = 'other';
    assert.equal((await send(url, otherPurpose)).status, 200);
    const noMetadata = event(); delete noMetadata.data.object.metadata;
    assert.equal((await send(url, noMetadata)).status, 200);
    assert.equal(logs.length, 0);
  });
});

test('trims webhook secret, sets nosniff and rejects empty or oversized signatures before reading the body', async () => {
  await fixture(async url => {
    const res = await send(url, event());
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  }, { secret: `  ${secret}\n` });

  await fixture(async url => {
    const res = await send(url, event());
    assert.equal(res.status, 503);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  }, { secret: '   \n' });

  for (const badSig of ['', '   ', 't=1,v1=' + 'a'.repeat(1024)]) {
    let bodyRead = false;
    const reply = {};
    const req = {
      method: 'POST',
      headers: { 'stripe-signature': badSig },
      async *[Symbol.asyncIterator]() { bodyRead = true; yield '{}'; },
    };
    const res = {
      setHeader() {},
      writeHead(status, headers) { reply.status = status; reply.headers = headers; },
      end(body) { reply.body = JSON.parse(body); },
    };
    await createHandler({ secret, liveMode: true, log: () => {} })(req, res);
    assert.equal(reply.status, 400);
    assert.deepEqual(reply.body, { error: 'invalid_signature' });
    assert.equal(reply.headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(bodyRead, false, 'body must not be read when signature header is empty or oversized');
  }
});
