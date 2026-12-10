'use strict';

const crypto = require('node:crypto');

const MAX_BODY_BYTES = 16 * 1024;
const MIN_MESSAGE_CHARS = 5;
const MAX_MESSAGE_CHARS = 4000;
const MAX_EMAIL_CHARS = 254;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX_REQUESTS = 5;

const CATEGORIES = new Set(['feature', 'bug', 'export', 'other']);
const CATEGORY_LABELS = {
  feature: 'Feature idea',
  bug: 'Bug report',
  export: 'Export / Pro',
  other: 'Feedback',
};
const PLATFORMS = new Set([
  'android',
  'ios',
  'ipados',
  'mac-app-store',
  'mac-direct',
  'web-hosted',
  'web-local',
  'site',
]);
const ALLOWED_ORIGINS = new Set(['https://editwitharya.app', 'https://www.editwitharya.app']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function sanitizeMeta(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.replace(/[^A-Za-z0-9._,()/-]+/g, ' ').trim().slice(0, maxLen);
}

function clientIP(req) {
  const forwarded = req.headers?.['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || 'unknown';
}

function createRateLimiter({ windowMs = RATE_WINDOW_MS, max = RATE_MAX_REQUESTS, now = () => Date.now() } = {}) {
  const buckets = new Map();
  return function allow(key) {
    const t = now();
    const cutoff = t - windowMs;
    const entries = (buckets.get(key) || []).filter((ts) => ts > cutoff);
    if (entries.length >= max) {
      buckets.set(key, entries);
      return false;
    }
    entries.push(t);
    buckets.set(key, entries);
    if (buckets.size > 2000) {
      for (const [k, v] of buckets) {
        if (!v.some((ts) => ts > cutoff)) buckets.delete(k);
      }
    }
    return true;
  };
}

function createHandler({
  resendApiKey = process.env.ARYA_FEEDBACK_RESEND_KEY || '',
  to = process.env.ARYA_FEEDBACK_TO || 'hello@pulsarcampaigns.app',
  from = process.env.ARYA_FEEDBACK_FROM || 'Arya Feedback <feedback@pulsarcampaigns.app>',
  fetchImpl = globalThis.fetch,
  log = console.info,
  allowRequest = createRateLimiter(),
  generateId = () => `fb_${crypto.randomBytes(6).toString('hex')}`,
} = {}) {
  return async function feedback(req, res) {
    const origin = typeof req.headers?.origin === 'string' ? req.headers.origin : '';
    const corsHeaders = {};
    if (origin && ALLOWED_ORIGINS.has(origin)) {
      corsHeaders['Access-Control-Allow-Origin'] = origin;
      corsHeaders['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
      corsHeaders['Access-Control-Allow-Headers'] = 'Content-Type';
      corsHeaders.Vary = 'Origin';
    }

    const reply = (status, body) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        ...corsHeaders,
      });
      res.end(JSON.stringify(body));
    };

    if (req.method === 'OPTIONS') {
      if (origin && !ALLOWED_ORIGINS.has(origin)) return reply(403, { error: 'origin_not_allowed' });
      res.writeHead(204, { 'Cache-Control': 'no-store', ...corsHeaders });
      return res.end();
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return reply(405, { error: 'method_not_allowed' });
    }

    if (origin && !ALLOWED_ORIGINS.has(origin)) {
      return reply(403, { error: 'origin_not_allowed' });
    }

    if (!resendApiKey) {
      return reply(503, { error: 'feedback_not_configured', message: 'Feedback is temporarily unavailable.' });
    }

    const ip = clientIP(req);
    if (!allowRequest(ip)) {
      return reply(429, {
        error: 'rate_limited',
        message: 'Too many messages sent recently. Please try again in a few minutes.',
      });
    }

    const declaredLength = req.headers?.['content-length'];
    if (declaredLength !== undefined) {
      const length = Number(declaredLength);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_BODY_BYTES) {
        return reply(413, { error: 'payload_too_large', message: 'Feedback message is too large.' });
      }
    }

    const chunks = [];
    let size = 0;
    try {
      for await (const chunk of req) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += bytes.length;
        if (size > MAX_BODY_BYTES) {
          return reply(413, { error: 'payload_too_large', message: 'Feedback message is too large.' });
        }
        chunks.push(bytes);
      }
    } catch {
      return reply(400, { error: 'invalid_body', message: 'Could not read feedback request.' });
    }

    let payload;
    try {
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      return reply(400, { error: 'invalid_json', message: 'Feedback payload must be valid JSON.' });
    }

    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return reply(400, { error: 'invalid_payload', message: 'Feedback payload must be a JSON object.' });
    }

    // Honeypot for automated web spam: accept silently without forwarding.
    if (typeof payload.website === 'string' && payload.website.trim().length > 0) {
      return reply(200, { received: true, id: generateId() });
    }

    const rawCategory = typeof payload.category === 'string' ? payload.category.trim().toLowerCase() : 'other';
    if (!CATEGORIES.has(rawCategory)) {
      return reply(400, { error: 'invalid_category', message: 'Choose a valid feedback category.' });
    }

    const message = typeof payload.message === 'string' ? payload.message.trim() : '';
    if (message.length < MIN_MESSAGE_CHARS) {
      return reply(400, {
        error: 'message_too_short',
        message: `Please enter at least ${MIN_MESSAGE_CHARS} characters of feedback.`,
      });
    }
    if (message.length > MAX_MESSAGE_CHARS) {
      return reply(400, {
        error: 'message_too_long',
        message: `Please keep feedback under ${MAX_MESSAGE_CHARS} characters.`,
      });
    }

    const email = typeof payload.email === 'string' ? payload.email.trim() : '';
    if (email && (email.length > MAX_EMAIL_CHARS || !EMAIL_RE.test(email))) {
      return reply(400, { error: 'invalid_email', message: 'Enter a valid email address, or leave it blank.' });
    }

    const rawPlatform = typeof payload.platform === 'string' ? payload.platform.trim().toLowerCase() : '';
    const platform = PLATFORMS.has(rawPlatform) ? rawPlatform : 'unknown';
    const appVersion = sanitizeMeta(payload.appVersion, 32);
    const osVersion = sanitizeMeta(payload.osVersion, 48);
    const device = sanitizeMeta(payload.device, 64);

    const id = generateId();
    const preview = message.replace(/\s+/g, ' ').slice(0, 64);
    const subject = `[Arya Feedback][${rawCategory}][${platform}] ${preview}`;

    const lines = [
      `Feedback ID: ${id}`,
      `Category: ${CATEGORY_LABELS[rawCategory]} (${rawCategory})`,
      `Platform: ${platform}`,
      appVersion ? `App version: ${appVersion}` : null,
      osVersion ? `OS: ${osVersion}` : null,
      device ? `Device: ${device}` : null,
      `Reply email: ${email || 'Not provided'}`,
      '',
      '--- Message ---',
      message,
    ].filter((line) => line !== null);

    const emailBody = {
      from,
      to: [to],
      subject,
      text: lines.join('\n'),
      ...(email ? { reply_to: email } : {}),
    };

    try {
      const upstream = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(emailBody),
      });
      if (!upstream.ok) {
        log(JSON.stringify({ event: 'arya_feedback_delivery_failed', id, status: upstream.status }));
        return reply(502, {
          error: 'delivery_failed',
          message: 'Could not deliver feedback right now. Please try again or use GitHub Issues.',
        });
      }
    } catch {
      log(JSON.stringify({ event: 'arya_feedback_delivery_error', id }));
      return reply(502, {
        error: 'delivery_failed',
        message: 'Could not deliver feedback right now. Please try again or use GitHub Issues.',
      });
    }

    // Never log message body, email address or client IP.
    log(JSON.stringify({
      event: 'arya_feedback',
      id,
      category: rawCategory,
      platform,
      appVersion: appVersion || null,
      hasEmail: Boolean(email),
    }));

    return reply(200, { received: true, id });
  };
}

module.exports = createHandler();
module.exports.createHandler = createHandler;
module.exports.createRateLimiter = createRateLimiter;
