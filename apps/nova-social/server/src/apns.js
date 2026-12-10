// إشعارات آبل (APNs) بمفتاح ‎.p8‎ — بلا مكتبات خارجية
import http2 from 'node:http2';
import crypto from 'node:crypto';
import { config } from './config.js';
import { db } from './db.js';

let cachedJwt = null;
let cachedAt = 0;

export const apnsEnabled = () => !!(config.apns.keyId && config.apns.teamId && config.apns.keyP8);

function jwt() {
  if (cachedJwt && Date.now() - cachedAt < 40 * 60 * 1000) return cachedJwt;
  const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: config.apns.keyId })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ iss: config.apns.teamId, iat: Math.floor(Date.now() / 1000) })).toString('base64url');
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${claims}`), {
    key: config.apns.keyP8, dsaEncoding: 'ieee-p1363',
  }).toString('base64url');
  cachedJwt = `${header}.${claims}.${sig}`;
  cachedAt = Date.now();
  return cachedJwt;
}

function sendOne(token, env, payload) {
  const host = env === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
  return new Promise((resolve) => {
    let client;
    try { client = http2.connect(host); } catch (e) { return resolve({ ok: false, reason: e.message }); }
    client.on('error', (e) => resolve({ ok: false, reason: e.message }));
    const req = client.request({
      ':method': 'POST', ':path': `/3/device/${token}`,
      authorization: `bearer ${jwt()}`,
      'apns-topic': config.apns.bundleId, 'apns-push-type': 'alert', 'apns-priority': '10',
      'content-type': 'application/json',
    });
    let status = 0; let data = '';
    req.on('response', (h) => { status = h[':status']; });
    req.on('data', (c) => { data += c; });
    req.on('end', () => {
      client.close();
      let reason = '';
      try { reason = JSON.parse(data).reason; } catch { /* */ }
      resolve({ ok: status === 200, status, reason });
    });
    req.on('error', (e) => { client.close(); resolve({ ok: false, reason: e.message }); });
    req.setTimeout(15000, () => { req.close(); client.close(); resolve({ ok: false, reason: 'timeout' }); });
    req.end(JSON.stringify(payload));
  });
}

export async function notify({ title, body, postId }) {
  if (!apnsEnabled()) return [];
  const devices = db.prepare('SELECT token, env FROM devices').all();
  const payload = { aps: { alert: { title, body }, sound: 'default', 'thread-id': 'posts' }, postId };
  const results = [];
  for (const d of devices) {
    const r = await sendOne(d.token, d.env, payload);
    if (!r.ok && ['BadDeviceToken', 'Unregistered', 'DeviceTokenNotForTopic'].includes(r.reason)) {
      db.prepare('DELETE FROM devices WHERE token = ?').run(d.token);
    }
    results.push({ token: d.token.slice(0, 8) + '…', ...r });
  }
  return results;
}
