'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createHandler, createRateLimiter, clientIP, MAX_BUCKETS } = require('./feedback.cjs');

function makeReq({ method = 'POST', headers = {}, body = '' } = {}) {
  const stream = Readable.from(body ? [Buffer.from(body)] : []);
  stream.method = method;
  const merged = method === 'POST' && !('content-type' in headers)
    ? { 'content-type': 'application/json', ...headers }
    : { ...headers };
  if (merged['content-type'] === undefined) delete merged['content-type'];
  stream.headers = merged;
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

test('rejects non-POST methods with 405, Allow: POST, OPTIONS and nosniff', async () => {
  const handler = createHandler({ resendApiKey: 'test-key' });
  const res = makeRes();
  await handler(makeReq({ method: 'GET' }), res);
  assert.equal(res.status, 405);
  assert.equal(res.headers.allow, 'POST, OPTIONS');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');

  const optRes = makeRes();
  await handler(makeReq({ method: 'OPTIONS', headers: { origin: 'https://editwitharya.app' } }), optRes);
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers['x-content-type-options'], 'nosniff');
});

test('returns 503 when Resend key is missing or whitespace-only', async () => {
  for (const key of ['', '   \n\t  ']) {
    const handler = createHandler({ resendApiKey: key });
    const res = makeRes();
    await handler(makeReq({ body: JSON.stringify({ category: 'feature', message: 'Add keyframe easing presets' }) }), res);
    assert.equal(res.status, 503);
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
  }
});

test('requires application/json Content-Type on POST', async () => {
  const handler = createHandler({ resendApiKey: 'test-key', fetchImpl: async () => ({ ok: true }), log: () => {} });

  for (const ct of [undefined, '', 'text/plain', 'application/x-www-form-urlencoded']) {
    const res = makeRes();
    await handler(makeReq({
      headers: { 'content-type': ct },
      body: JSON.stringify({ category: 'feature', message: 'Valid feedback body' }),
    }), res);
    assert.equal(res.status, 415);
    assert.equal(JSON.parse(res.body).error, 'unsupported_media_type');
  }

  const okRes = makeRes();
  await handler(makeReq({
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ category: 'feature', message: 'Valid feedback body' }),
  }), okRes);
  assert.equal(okRes.status, 200);
});

test('validates message length, category, and tightened email regex', async () => {
  const handler = createHandler({ resendApiKey: 'test-key', fetchImpl: async () => ({ ok: true }), allowRequest: () => true, log: () => {} });

  let res = makeRes();
  await handler(makeReq({ body: JSON.stringify({ category: 'feature', message: 'hi' }) }), res);
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).error, 'message_too_short');

  res = makeRes();
  await handler(makeReq({ body: JSON.stringify({ category: 'invalid', message: 'Valid message here' }) }), res);
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(res.body).error, 'invalid_category');

  for (const badEmail of [
    'not-an-email',
    'a..b@example.com',
    '.a@example.com',
    'a.@example.com',
    'user@-example.com',
    'user@example-.com',
    'user@example.123',
    'user@example.c',
    '"quoted"@example.com',
    'a<script>@example.com',
    'user@example.com\rbcc:evil@example.com',
  ]) {
    res = makeRes();
    await handler(makeReq({ body: JSON.stringify({ category: 'bug', message: 'Valid message here', email: badEmail }) }), res);
    assert.equal(res.status, 400, `should reject ${JSON.stringify(badEmail)}`);
    assert.equal(JSON.parse(res.body).error, 'invalid_email');
  }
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

test('forwards valid feedback to Resend with trimmed key, timeout signal, sanitized subject/body, and zero PII logs', async () => {
  const sent = [];
  const logs = [];
  const handler = createHandler({
    resendApiKey: '  re_test_key\n',
    to: 'owner@example.com',
    from: 'Arya Feedback <feedback@example.com>',
    fetchImpl: async (url, init) => {
      sent.push({ url, headers: init.headers, signal: init.signal, body: JSON.parse(init.body) });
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
      message: 'Please\u0000 add \u202Ecustom\u2066 LUT\x1b folders\r\nfor color grading.',
      email: 'editor+pro@sub.example.com',
      platform: 'ipados',
      appVersion: '1.4.4 (22)',
      osVersion: 'iPadOS 26.6',
      device: 'iPad',
    }),
  }), res);

  assert.equal(res.status, 200);
  assert.equal(res.headers['access-control-allow-origin'], 'https://editwitharya.app');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.deepEqual(JSON.parse(res.body), { received: true, id: 'fb_abc123' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://api.resend.com/emails');
  assert.equal(sent[0].headers.Authorization, 'Bearer re_test_key');
  assert.ok(sent[0].signal instanceof AbortSignal, 'fetch must pass AbortSignal.timeout');
  assert.equal(sent[0].body.reply_to, 'editor+pro@sub.example.com');
  assert.match(sent[0].body.subject, /^\[Arya Feedback\]\[feature\]\[ipados\]/);
  assert.doesNotMatch(sent[0].body.subject, /[\u0000-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/);
  assert.match(sent[0].body.text, /Please add \u202Ecustom\u2066 LUT folders\nfor color grading\./);
  assert.doesNotMatch(sent[0].body.text, /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/);
  assert.match(sent[0].body.text, /App version: 1\.4\.4 \(22\)/);

  // Logs must never include user message or email address.
  assert.equal(logs.length, 1);
  assert.ok(!logs[0].includes('editor+pro@sub.example.com'));
  assert.ok(!logs[0].includes('custom'));
  assert.deepEqual(JSON.parse(logs[0]), {
    event: 'arya_feedback',
    id: 'fb_abc123',
    category: 'feature',
    platform: 'ipados',
    appVersion: '1.4.4 (22)',
    hasEmail: true,
  });
});

test('clientIP prefers x-vercel-forwarded-for, then x-real-ip, before x-forwarded-for', () => {
  assert.equal(clientIP({
    headers: {
      'x-vercel-forwarded-for': '203.0.113.1, 10.0.0.1',
      'x-real-ip': '203.0.113.2',
      'x-forwarded-for': '198.51.100.99',
    },
    socket: { remoteAddress: '127.0.0.1' },
  }), '203.0.113.1');

  assert.equal(clientIP({
    headers: {
      'x-real-ip': '203.0.113.2',
      'x-forwarded-for': '198.51.100.99',
    },
    socket: { remoteAddress: '127.0.0.1' },
  }), '203.0.113.2');

  assert.equal(clientIP({
    headers: { 'x-forwarded-for': '198.51.100.99, 10.0.0.2' },
    socket: { remoteAddress: '127.0.0.1' },
  }), '198.51.100.99');
});

test('createRateLimiter enforces hard MAX_BUCKETS LRU cap against high-cardinality IP floods', () => {
  const small = createRateLimiter({ max: 2, windowMs: 60_000, maxBuckets: 3, now: () => 1000 });
  assert.equal(small('ip1'), true);
  assert.equal(small('ip2'), true);
  assert.equal(small('ip3'), true);
  // Touch ip1 so ip2 becomes least-recently-used.
  assert.equal(small('ip1'), true);
  assert.equal(small('ip4'), true);
  assert.equal(small._buckets.size, 3);
  assert.equal(small._buckets.has('ip2'), false);
  assert.equal(small._buckets.has('ip1'), true);
  assert.equal(small('ip1'), false);

  const bounded = createRateLimiter({ now: () => 1000 });
  for (let i = 0; i < MAX_BUCKETS + 500; i++) {
    assert.equal(bounded(`192.0.2.${i}`), true);
  }
  assert.equal(bounded._buckets.size, MAX_BUCKETS);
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
      headers: { 'x-vercel-forwarded-for': '203.0.113.5', 'x-forwarded-for': `198.51.100.${i}` },
      body: JSON.stringify({ category: 'bug', message: 'Valid feedback message' }),
    }), res);
    assert.equal(res.status, 200);
  }
  const limited = makeRes();
  await handler(makeReq({
    headers: { 'x-vercel-forwarded-for': '203.0.113.5', 'x-forwarded-for': '198.51.100.99' },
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

test('accepts android platform feedback and forwards it to support@editwitharya.app by default', async () => {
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
  assert.deepEqual(sent[0].to, ['support@editwitharya.app']);
  assert.match(sent[0].subject, /^\[Arya Feedback\]\[bug\]\[android\]/);
  assert.match(sent[0].text, /Platform: android/);
});
