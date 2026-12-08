// Shared helpers for Cloudflare R2 SigV4 Presigned URLs and request validation

export const MAX_TOTAL_BYTES = 1024 * 1024 * 1024; // 1 GB
export const MAX_FILE_COUNT = 30;
export const ALLOWED_EXTENSIONS = new Set(['wav', 'mp3', 'flac', 'zip']);

const encoder = new TextEncoder();

export function corsHeaders(origin = '*') {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

export function jsonResponse(data, status = 200, origin = '*') {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders(origin),
    },
  });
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

export const VALID_COMMISSION_STATUSES = new Set(['open', 'limited', 'closed']);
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
