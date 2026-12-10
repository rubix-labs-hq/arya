'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createHandler, createRateLimiter } = require('./feedback.cjs');

function makeReq({ method = 'POST', headers = {}, body = '' } = {}) {
  const stream = Readable.from(body ? [Buffer.from(body)] : []);
  stream.method = method;
  stream.headers = headers;
  stream.socket = { remoteAddress: '198.51.100.10' };
  return stream;
}

function makeRes() {
  const res = {
    status: null,
    headers: {},
    body: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    writeHead(status, headers = {}) {
      this.status = status;
      for (const [k, v] of Object.entries(headers)) this.headers[k.toLowerCase()] = v;
    },
    end(chunk = '') { this.body += chunk; },
  };
  return res;
}

test('rejects non-POST methods with 405', async () => {
  const handler = createHandler({ resendApiKey: 'test-key' });
  const res = makeRes();
  await handler(makeReq({ method: 'GET' }), res);
  assert.equal(res.status, 405);
  assert.equal(res.headers.allow, 'POST');
});

test('returns 503 when Resend key is not configured', async () => {
  const handler = createHandler({ resendApiKey: '' });
  const res = makeRes();
  await handler(makeReq({ body: JSON.stringify({ category: 'feature', message: 'Add keyframe easing presets' }) }), res);
  assert.equal(res.status, 503);
});

test('validates message length, category, and email', async () => {
  const handler = createHandler({ resendApiKey: 'test-key', fetchImpl: async () => ({ ok: true }) });

  let res = makeRes();
  await handler(makeReq({ body: JSON.stringify({ category: 'feature', message: 'hi' }) }), res);
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).error, 'message_too_short');

  res = makeRes();
  await handler(makeReq({ body: JSON.stringify({ category: 'invalid', message: 'Valid message here' }) }), res);
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).error, 'invalid_category');

  res = makeRes();
  await handler(makeReq({ body: JSON.stringify({ category: 'bug', message: 'Valid message here', email: 'not-an-email' }) }), res);
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).error, 'invalid_email');
});

test('honeypot accepts silently without calling upstream', async () => {
  let called = false;
  const handler = createHandler({
    resendApiKey: 'test-key',
    fetchImpl: async () => { called = true; return { ok: true }; },
    generateId: () => 'fb_bot123',
  });
  const res = makeRes();
  await handler(makeReq({
    body: JSON.stringify({ category: 'feature', message: 'Spam message', website: 'https://spam.example' }),
  }), res);
  assert.equal(res.status, 200);
  assert.equal(called, false);
  assert.deepEqual(JSON.parse(res.body), { received: true, id: 'fb_bot123' });
});

test('forwards valid feedback to Resend without logging PII', async () => {
  const sent = [];
  const logs = [];
  const handler = createHandler({
    resendApiKey: 're_test_key',
    to: 'owner@example.com',
    from: 'Arya Feedback <feedback@example.com>',
    fetchImpl: async (url, init) => {
      sent.push({ url, headers: init.headers, body: JSON.parse(init.body) });
      return { ok: true, status: 200 };
    },
    log: (line) => logs.push(line),
    generateId: () => 'fb_abc123',
  });
  const res = makeRes();
  await handler(makeReq({
    headers: { origin: 'https://editwitharya.app' },
    body: JSON.stringify({
      category: 'feature',
      message: 'Please add custom LUT folders for color grading.',
      email: 'editor@example.com',
      platform: 'ipados',
      appVersion: '1.4.4 (22)',
      osVersion: 'iPadOS 26.6',
      device: 'iPad',
    }),
  }), res);

  assert.equal(res.status, 200);
  assert.equal(res.headers['access-control-allow-origin'], 'https://editwitharya.app');
  assert.deepEqual(JSON.parse(res.body), { received: true, id: 'fb_abc123' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://api.resend.com/emails');
  assert.equal(sent[0].body.reply_to, 'editor@example.com');
  assert.match(sent[0].body.subject, /^\[Arya Feedback\]\[feature\]\[ipados\]/);
  assert.match(sent[0].body.text, /Please add custom LUT folders/);
  assert.match(sent[0].body.text, /App version: 1\.4\.4 \(22\)/);

  // Logs must never include user message or email address.
  assert.equal(logs.length, 1);
  assert.ok(!logs[0].includes('editor@example.com'));
  assert.ok(!logs[0].includes('custom LUT'));
  assert.deepEqual(JSON.parse(logs[0]), {
    event: 'arya_feedback',
    id: 'fb_abc123',
    category: 'feature',
    platform: 'ipados',
    appVersion: '1.4.4 (22)',
    hasEmail: true,
  });
});

test('enforces per-IP rate limiting and blocks untrusted origins', async () => {
  const limiter = createRateLimiter({ max: 2, windowMs: 60_000, now: () => 1000 });
  const handler = createHandler({
    resendApiKey: 're_test_key',
    fetchImpl: async () => ({ ok: true }),
    allowRequest: limiter,
    log: () => {},
  });

  const badOriginRes = makeRes();
  await handler(makeReq({
    headers: { origin: 'https://evil.example' },
    body: JSON.stringify({ category: 'bug', message: 'Blocked origin test' }),
  }), badOriginRes);
  assert.equal(badOriginRes.status, 403);

  for (let i = 0; i < 2; i++) {
    const res = makeRes();
    await handler(makeReq({
      headers: { 'x-forwarded-for': '203.0.113.5' },
      body: JSON.stringify({ category: 'bug', message: 'Valid feedback message' }),
    }), res);
    assert.equal(res.status, 200);
  }
  const limited = makeRes();
  await handler(makeReq({
    headers: { 'x-forwarded-for': '203.0.113.5' },
    body: JSON.stringify({ category: 'bug', message: 'Third message should limit' }),
  }), limited);
  assert.equal(limited.status, 429);
});

test('returns 502 on upstream Resend failure', async () => {
  const handler = createHandler({
    resendApiKey: 're_test_key',
    fetchImpl: async () => ({ ok: false, status: 500 }),
    log: () => {},
  });
  const res = makeRes();
  await handler(makeReq({
    body: JSON.stringify({ category: 'export', message: '4K export question here' }),
  }), res);
  assert.equal(res.status, 502);
  assert.equal(JSON.parse(res.body).error, 'delivery_failed');
});

test('accepts android platform feedback and forwards it to hello@pulsarcampaigns.app by default', async () => {
  const sent = [];
  const handler = createHandler({
    resendApiKey: 're_test_key',
    fetchImpl: async (_url, init) => {
      sent.push(JSON.parse(init.body));
      return { ok: true, status: 200 };
    },
    log: () => {},
    generateId: () => 'fb_android1',
  });
  const res = makeRes();
  await handler(makeReq({
    headers: { origin: 'https://editwitharya.app' },
    body: JSON.stringify({
      category: 'bug',
      platform: 'android',
      message: 'Timeline zoom works smoothly on Pixel.',
    }),
  }), res);
  assert.equal(res.status, 200);
  assert.deepEqual(sent[0].to, ['hello@pulsarcampaigns.app']);
  assert.match(sent[0].subject, /^\[Arya Feedback\]\[bug\]\[android\]/);
  assert.match(sent[0].text, /Platform: android/);
});
