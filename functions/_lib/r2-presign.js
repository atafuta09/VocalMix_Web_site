// Shared helpers for Cloudflare R2 SigV4 Presigned URLs and request validation

export const MAX_TOTAL_BYTES = 1024 * 1024 * 1024; // 1 GB
export const MAX_FILE_COUNT = 30;
export const ALLOWED_EXTENSIONS = new Set(['wav', 'mp3', 'flac', 'zip']);

const encoder = new TextEncoder();

export function getAllowedOrigin(request, env) {
  const reqOrigin = request?.headers?.get('Origin');
  if (!reqOrigin) return null;

  const allowed = new Set();
  try {
    allowed.add(new URL(request.url).origin);
  } catch {}

  if (env?.ALLOWED_ORIGIN) {
    for (const item of String(env.ALLOWED_ORIGIN).split(',')) {
      const trimmed = item.trim();
      if (trimmed) allowed.add(trimmed);
    }
  }

  return allowed.has(reqOrigin) ? reqOrigin : null;
}

export function corsHeaders(request, env, methods = 'POST, OPTIONS') {
  const headers = {
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
  const allowedOrigin = request ? getAllowedOrigin(request, env) : null;
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
  }
  return headers;
}

export function jsonResponse(data, status = 200, request = null, env = null) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(request, env),
    },
  });
}

export async function readJsonWithLimit(request, maxBytes = 65536) {
  const contentLength = request.headers.get('Content-Length');
  if (contentLength && Number(contentLength) > maxBytes) {
    return { ok: false, status: 413, error: 'Payload too large.' };
  }
  let rawText;
  try {
    rawText = await request.text();
  } catch {
    return { ok: false, status: 400, error: 'Failed to read request body.' };
  }
  if (encoder.encode(rawText).byteLength > maxBytes) {
    return { ok: false, status: 413, error: 'Payload too large.' };
  }
  try {
    return { ok: true, data: JSON.parse(rawText) };
  } catch {
    return { ok: false, status: 400, error: 'Invalid JSON payload.' };
  }
}

export function getExtension(filename) {
  const parts = String(filename || '').split('.');
  return parts.length > 1 ? parts.pop().toLowerCase() : '';
}

export function sanitizeFileName(filename) {
  const base = String(filename || 'audio.wav')
    .replace(/[/\\?%*:|"<>]/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 120);
  return base || 'audio.wav';
}

export function sanitizeOrderId(orderId) {
  const cleaned = String(orderId || '').replace(/[^A-Za-z0-9_-]/g, '');
  return cleaned || `KS-${new Date().getUTCFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
}

function toHex(buffer) {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function sha256Hex(message) {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(message));
  return toHex(hash);
}

async function hmacSha256(keyBytes, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    typeof keyBytes === 'string' ? encoder.encode(keyBytes) : keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return crypto.subtle.sign('HMAC', key, encoder.encode(message));
}

function encodeRfc3986(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) =>
    '%' + c.charCodeAt(0).toString(16).toUpperCase()
  );
}

function encodeR2Path(key) {
  return key
    .split('/')
    .map((segment) => encodeRfc3986(segment))
    .join('/');
}

/**
 * Generates an AWS SigV4 Presigned URL for Cloudflare R2 (PUT or GET).
 */
export async function createR2PresignedUrl({
  method,
  accountId,
  bucketName,
  accessKeyId,
  secretAccessKey,
  objectKey,
  expiresSeconds = 900,
  extraQueryParams = [],
}) {
  const host = `${accountId}.r2.cloudflarestorage.com`;
  const region = 'auto';
  const service = 's3';

  const now = new Date();
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const amzDate = iso; // YYYYMMDDTHHMMSSZ
  const dateStamp = iso.slice(0, 8); // YYYYMMDD

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const canonicalUri = `/${encodeRfc3986(bucketName)}/${encodeR2Path(objectKey)}`;

  const queryParams = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${accessKeyId}/${credentialScope}`],
    ['X-Amz-Date', amzDate],
    ['X-Amz-Expires', String(expiresSeconds)],
    ['X-Amz-SignedHeaders', 'host'],
    ...extraQueryParams,
  ].sort((a, b) => {
    const ka = encodeRfc3986(a[0]);
    const kb = encodeRfc3986(b[0]);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });

  const canonicalQueryString = queryParams
    .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
    .join('&');

  const canonicalHeaders = `host:${host}\n`;
  const signedHeaders = 'host';
  const payloadHash = 'UNSIGNED-PAYLOAD';

  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    await sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = await hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  const kSigning = await hmacSha256(kService, 'aws4_request');
  const signature = toHex(await hmacSha256(kSigning, stringToSign));

  return `https://${host}${canonicalUri}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
}

export const VALID_COMMISSION_STATUSES = new Set(['open', 'limited', 'closed', 'maintenance']);
const STATUS_OBJECT_KEY = 'config/status.json';

function hasR2Config(env) {
  return Boolean(
    env?.R2_ACCOUNT_ID &&
    env?.R2_BUCKET_NAME &&
    env?.R2_ACCESS_KEY_ID &&
    env?.R2_SECRET_ACCESS_KEY
  );
}

export async function getCommissionStatus(env) {
  if (!hasR2Config(env)) {
    return { status: 'open', updatedAt: null };
  }
  try {
    const getUrl = await createR2PresignedUrl({
      method: 'GET',
      accountId: env.R2_ACCOUNT_ID,
      bucketName: env.R2_BUCKET_NAME,
      accessKeyId: env.R2_ACCESS_KEY_ID,
      secretAccessKey: env.R2_SECRET_ACCESS_KEY,
      objectKey: STATUS_OBJECT_KEY,
      expiresSeconds: 60,
    });
    const res = await fetch(getUrl);
    if (!res.ok) {
      return { status: 'open', updatedAt: null };
    }
    const data = await res.json();
    const status = VALID_COMMISSION_STATUSES.has(data?.status) ? data.status : 'open';
    return {
      status,
      updatedAt: data?.updatedAt || null,
    };
  } catch {
    return { status: 'open', updatedAt: null };
  }
}

export async function setCommissionStatus(env, nextStatus, updatedBy = '') {
  if (!hasR2Config(env)) {
    throw new Error('R2 environment variables are not configured.');
  }
  if (!VALID_COMMISSION_STATUSES.has(nextStatus)) {
    throw new Error(`Invalid status: ${nextStatus}`);
  }
  const payload = {
    status: nextStatus,
    updatedAt: new Date().toISOString(),
    updatedBy: String(updatedBy || ''),
  };
  const putUrl = await createR2PresignedUrl({
    method: 'PUT',
    accountId: env.R2_ACCOUNT_ID,
    bucketName: env.R2_BUCKET_NAME,
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    objectKey: STATUS_OBJECT_KEY,
    expiresSeconds: 60,
  });
  const res = await fetch(putUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    throw new Error(`Failed to save status to R2 (HTTP ${res.status})`);
  }
  return payload;
}

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64url) {
  const padded = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function timingSafeEqualBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

export async function createUploadToken(env, { orderId, keys, ttlSeconds = 1800 }) {
  if (!env?.R2_SECRET_ACCESS_KEY) {
    throw new Error('R2_SECRET_ACCESS_KEY is not configured.');
  }
  const payload = {
    orderId,
    keys,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const payloadB64 = bytesToBase64Url(encoder.encode(JSON.stringify(payload)));
  const sigBuf = await hmacSha256(`upload-token:${env.R2_SECRET_ACCESS_KEY}`, payloadB64);
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuf));
  return `${payloadB64}.${sigB64}`;
}

export async function verifyUploadToken(env, token) {
  if (!env?.R2_SECRET_ACCESS_KEY) {
    return { ok: false, error: 'Server signing secret missing.' };
  }
  const parts = String(token || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    return { ok: false, error: 'Missing or malformed upload token.' };
  }
  const [payloadB64, sigB64] = parts;
  try {
    const expectedSig = new Uint8Array(
      await hmacSha256(`upload-token:${env.R2_SECRET_ACCESS_KEY}`, payloadB64)
    );
    const actualSig = base64UrlToBytes(sigB64);
    if (!timingSafeEqualBytes(expectedSig, actualSig)) {
      return { ok: false, error: 'Invalid upload token signature.' };
    }
    const payloadJson = new TextDecoder().decode(base64UrlToBytes(payloadB64));
    const payload = JSON.parse(payloadJson);
    if (!payload?.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      return { ok: false, error: 'Upload token expired.' };
    }
    return { ok: true, payload };
  } catch {
    return { ok: false, error: 'Invalid upload token.' };
  }
}

export function isValidOrderObjectKey(objectKey, orderId) {
  const key = String(objectKey || '');
  if (!key || key.includes('..') || key.includes('\\') || /[\x00-\x1f\x7f]/.test(key)) {
    return false;
  }
  const parts = key.split('/');
  if (parts.length !== 4) return false;
  if (parts[0] !== 'orders') return false;
  if (!/^20\d{2}$/.test(parts[1])) return false;
  if (parts[2] !== orderId) return false;
  if (!parts[3] || parts[3].length > 160) return false;
  return true;
}

export async function headR2Object(env, objectKey) {
  const headUrl = await createR2PresignedUrl({
    method: 'HEAD',
    accountId: env.R2_ACCOUNT_ID,
    bucketName: env.R2_BUCKET_NAME,
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    objectKey,
    expiresSeconds: 60,
  });
  const res = await fetch(headUrl, { method: 'HEAD' });
  return {
    exists: res.ok,
    status: res.status,
    size: Number(res.headers.get('content-length')) || 0,
  };
}
