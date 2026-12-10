// تشفير رموز الوصول (AES-256-GCM) قبل حفظها في قاعدة البيانات
import crypto from 'node:crypto';
import { config } from './config.js';

const key = Buffer.from(config.encryptionKey, 'hex');

export function encrypt(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

export function decrypt(payload) {
  const [v, ivB, tagB, encB] = String(payload).split(':');
  if (v !== 'v1') throw new Error('صيغة تشفير غير معروفة');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivB, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(encB, 'base64')), decipher.final()]).toString('utf8');
}

export function randomId(bytes = 16) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function appSecretProof(token) {
  return crypto.createHmac('sha256', config.meta.appSecret).update(token).digest('hex');
}
