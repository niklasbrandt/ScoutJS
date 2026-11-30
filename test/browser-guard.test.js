import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { browserGuard, parseList } from '../lib/browser-guard.js';

// What a hostile web page open in the owner's browser can do to a tool that listens on a private
// address (a tailnet IP, localhost): send requests from the owner's browser, with the owner's
// network position. These tests pin down that it cannot change anything and cannot read anything.

function start(options) {
  const app = express();
  app.use(browserGuard(options));
  app.use(express.json());
  app.get('/api/items', (_req, res) => res.json({ items: [] }));
  app.post('/api/scrape', (_req, res) => res.json({ success: true }));
  app.post('/api/action/:name', (_req, res) => res.json({ success: true }));
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function request(server, { method = 'GET', path = '/api/items', headers = {} }) {
  const { port } = server.address();
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end(method === 'POST' ? '{}' : undefined);
  });
}

const json = { 'content-type': 'application/json' };

test('a cross-site browser POST (Sec-Fetch-Site: cross-site) is refused', async () => {
  const s = await start({});
  try {
    const r = await request(s, { method: 'POST', path: '/api/scrape', headers: { ...json, 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' } });
    assert.equal(r.status, 403);
  } finally { s.close(); }
});

test('same-site (a sibling subdomain) is not same-origin either', async () => {
  const s = await start({});
  try {
    const r = await request(s, { method: 'POST', path: '/api/scrape', headers: { ...json, 'sec-fetch-site': 'same-site' } });
    assert.equal(r.status, 403);
  } finally { s.close(); }
});

test('a form-style cross-origin POST without Sec-Fetch-Site but with a foreign Origin is refused', async () => {
  const s = await start({});
  try {
    const r = await request(s, { method: 'POST', path: '/api/action/generate_message', headers: { 'content-type': 'text/plain', origin: 'https://evil.example', host: '127.0.0.1' } });
    assert.equal(r.status, 403);
  } finally { s.close(); }
});

test('Origin: null (sandboxed iframe, data: URL) is refused', async () => {
  const s = await start({});
  try {
    const r = await request(s, { method: 'POST', path: '/api/scrape', headers: { ...json, origin: 'null' } });
    assert.equal(r.status, 403);
  } finally { s.close(); }
});

test('the dashboard itself (same-origin) still works, with and without Sec-Fetch-Site', async () => {
  const s = await start({});
  try {
    const host = `127.0.0.1:${s.address().port}`;
    const a = await request(s, { method: 'POST', path: '/api/scrape', headers: { 'sec-fetch-site': 'same-origin', origin: `http://${host}`, host } });
    const b = await request(s, { method: 'POST', path: '/api/scrape', headers: { origin: `http://${host}`, host } });
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
  } finally { s.close(); }
});

test('a non-browser client (no Origin, no Sec-Fetch-Site: curl, a script) still works', async () => {
  const s = await start({});
  try {
    assert.equal((await request(s, { method: 'POST', path: '/api/scrape', headers: json })).status, 200);
  } finally { s.close(); }
});

test('no wildcard CORS: a cross-origin page cannot read an API response, and the preflight is not approved', async () => {
  const s = await start({});
  try {
    const get = await request(s, { headers: { origin: 'https://evil.example' } });
    assert.equal(get.headers['access-control-allow-origin'], undefined);
    const pre = await request(s, { method: 'OPTIONS', path: '/api/scrape', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    assert.equal(pre.headers['access-control-allow-origin'], undefined);
  } finally { s.close(); }
});

test('an explicit CORS allowlist admits only the listed origin', async () => {
  const s = await start({ corsOrigins: ['https://dash.example'] });
  try {
    const ok = await request(s, { headers: { origin: 'https://dash.example' } });
    const bad = await request(s, { headers: { origin: 'https://evil.example' } });
    assert.equal(ok.headers['access-control-allow-origin'], 'https://dash.example');
    assert.equal(bad.headers['access-control-allow-origin'], undefined);
  } finally { s.close(); }
});

test('DNS rebinding: a Host that is not on the allowlist is refused, even for a GET', async () => {
  const s = await start({ allowedHosts: ['open.zero', '100.116.160.123'] });
  try {
    assert.equal((await request(s, { headers: { host: 'attacker.example' } })).status, 421);
    assert.equal((await request(s, { headers: { host: 'attacker.example:3000' } })).status, 421);
    assert.equal((await request(s, { headers: { host: 'open.zero' } })).status, 200);
    assert.equal((await request(s, { headers: { host: '100.116.160.123:80' } })).status, 200);
    // the rebinding page's own POST carries a matching Origin and Host, so only the allowlist stops it
    const r = await request(s, { method: 'POST', path: '/api/scrape', headers: { host: 'attacker.example', origin: 'http://attacker.example', 'sec-fetch-site': 'same-origin' } });
    assert.equal(r.status, 421);
  } finally { s.close(); }
});

test('every response carries the anti-clickjacking and anti-sniffing headers', async () => {
  const s = await start({});
  try {
    const r = await request(s, {});
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    assert.equal(r.headers['x-frame-options'], 'DENY');
    assert.equal(r.headers['referrer-policy'], 'no-referrer');
  } finally { s.close(); }
});

test('parseList trims, drops empties and handles undefined', () => {
  assert.deepEqual(parseList(' a, b ,,c '), ['a', 'b', 'c']);
  assert.deepEqual(parseList(undefined), []);
  assert.deepEqual(parseList(''), []);
});
