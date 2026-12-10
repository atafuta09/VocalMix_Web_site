// Shared Cloudflare R2 storage, validation, and calculation helpers for Coupons

import { createR2PresignedUrl } from './r2-presign.js';

export const COUPONS_OBJECT_KEY = 'config/coupons.json';
export const COUPON_CODE_REGEX = /^[A-Z0-9_-]{3,32}$/;

export const ALL_PLAN_IDS = [
  'full',
  'one_chorus',
  'short',
  'ticket_short_5',
  'ticket_short_10',
  'ticket_use',
];

const encoder = new TextEncoder();

function hasR2Config(env) {
  return Boolean(
    env?.R2_ACCOUNT_ID &&
    env?.R2_BUCKET_NAME &&
    env?.R2_ACCESS_KEY_ID &&
    env?.R2_SECRET_ACCESS_KEY
  );
}

export function normalizeCouponCode(raw) {
  const cleaned = String(raw || '').trim().toUpperCase();
  return COUPON_CODE_REGEX.test(cleaned) ? cleaned : '';
}

async function sha256Bytes(text) {
  const buf = await crypto.subtle.digest('SHA-256', encoder.encode(String(text || '')));
  return new Uint8Array(buf);
}

export async function verifyAdminSecret(request, env) {
  const expected = String(env?.ADMIN_SECRET || '').trim();
  if (!expected) {
    return { ok: false, status: 500, error: 'ADMIN_SECRET is not configured on Cloudflare.' };
  }
  const provided = String(request?.headers?.get('X-Admin-Secret') || '').trim();
  if (!provided) {
    return { ok: false, status: 401, error: '管理者シークレットキーが必要です。' };
  }
  const [a, b] = await Promise.all([sha256Bytes(expected), sha256Bytes(provided)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  if (diff !== 0) {
    return { ok: false, status: 401, error: '管理者シークレットキーが正しくありません。' };
  }
  return { ok: true };
}

export async function loadCouponsFromR2(env) {
  if (!hasR2Config(env)) {
    throw new Error('R2 environment variables are not configured.');
  }
  const getUrl = await createR2PresignedUrl({
    method: 'GET',
    accountId: env.R2_ACCOUNT_ID,
    bucketName: env.R2_BUCKET_NAME,
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    objectKey: COUPONS_OBJECT_KEY,
    expiresSeconds: 60,
  });
  const res = await fetch(getUrl);
  if (res.status === 404) {
    return [];
  }
  if (!res.ok) {
    throw new Error(`Failed to read coupons from R2 (HTTP ${res.status})`);
  }
  const data = await res.json();
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.coupons)) return data.coupons;
  return [];
}

export async function saveCouponsToR2(env, coupons) {
  if (!hasR2Config(env)) {
    throw new Error('R2 environment variables are not configured.');
  }
  const payload = {
    updatedAt: new Date().toISOString(),
    coupons: Array.isArray(coupons) ? coupons : [],
  };
  const putUrl = await createR2PresignedUrl({
    method: 'PUT',
    accountId: env.R2_ACCOUNT_ID,
    bucketName: env.R2_BUCKET_NAME,
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
    objectKey: COUPONS_OBJECT_KEY,
    expiresSeconds: 60,
  });
  const res = await fetch(putUrl, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(payload, null, 2),
  });
  if (!res.ok) {
    throw new Error(`Failed to save coupons to R2 (HTTP ${res.status})`);
  }
  return payload;
}

export function sanitizeCouponInput(raw, existing = null) {
  const code = normalizeCouponCode(raw?.code);
  if (!code) {
    return { ok: false, error: 'クーポンコードは3〜32文字の半角英数字・ハイフン・アンダースコアで指定してください。' };
  }

  const discountType = raw?.discount_type === 'percent' ? 'percent' : 'fixed';
  const discountValue = Math.max(0, Math.floor(Number(raw?.discount_value) || 0));
  if (discountValue <= 0) {
    return { ok: false, error: '割引額または割引率は1以上の数値を指定してください。' };
  }
  if (discountType === 'percent' && discountValue > 100) {
    return { ok: false, error: '割引率は1〜100%の範囲で指定してください。' };
  }

  const maxDiscount = Math.max(0, Math.floor(Number(raw?.max_discount) || 0));
  const applyTarget = raw?.apply_target === 'base_only' ? 'base_only' : 'total';

  const rawPlans = Array.isArray(raw?.allowed_plans) ? raw.allowed_plans : ['full', 'one_chorus', 'short'];
  const allowedPlans = rawPlans.filter((p) => ALL_PLAN_IDS.includes(String(p)));
  if (allowedPlans.length === 0) {
    return { ok: false, error: '対象プランを1つ以上選択してください。' };
  }

  const minOrderAmount = Math.max(0, Math.floor(Number(raw?.min_order_amount) || 0));
  const maxUses = Math.max(0, Math.floor(Number(raw?.max_uses) || 0)); // 0 = unlimited
  const startsAt = String(raw?.starts_at || '').trim().slice(0, 32);
  const expiresAt = String(raw?.expires_at || '').trim().slice(0, 32);
  const enabled = raw?.enabled !== false;
  const title = String(raw?.title || '').trim().slice(0, 80);
  const notes = String(raw?.notes || '').trim().slice(0, 500);
  const nowIso = new Date().toISOString();

  return {
    ok: true,
    coupon: {
      code,
      title,
      discount_type: discountType,
      discount_value: discountValue,
      max_discount: discountType === 'percent' ? maxDiscount : 0,
      apply_target: applyTarget,
      allowed_plans: allowedPlans,
      min_order_amount: minOrderAmount,
      max_uses: maxUses,
      used_count: Number.isFinite(Number(raw?.used_count))
        ? Math.max(0, Math.floor(Number(raw.used_count)))
        : (existing ? Number(existing.used_count) || 0 : 0),
      starts_at: startsAt,
      expires_at: expiresAt,
      enabled,
      notes,
      created_at: existing?.created_at || nowIso,
      updated_at: nowIso,
      usage_logs: Array.isArray(existing?.usage_logs) ? existing.usage_logs : [],
    },
  };
}

function parseJstBoundary(dateStr, isEnd = false) {
  const s = String(dateStr || '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const suffix = isEnd ? 'T23:59:59+09:00' : 'T00:00:00+09:00';
    const d = new Date(s + suffix);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) {
    const withSec = s.length === 16 ? `${s}:00` : s;
    const d = new Date(`${withSec}+09:00`);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function evaluateCoupon(coupon, { planId, basePrice = 0, optionsPrice = 0, now = new Date() }) {
  if (!coupon) {
    return { valid: false, error: '入力されたクーポンコードが見つかりません。' };
  }
  if (coupon.enabled === false) {
    return { valid: false, error: 'このクーポンは現在ご利用いただけません。' };
  }

  const nowMs = now instanceof Date ? now.getTime() : Date.now();
  const startDate = parseJstBoundary(coupon.starts_at, false);
  if (startDate && nowMs < startDate.getTime()) {
    return { valid: false, error: 'このクーポンはまだ利用開始日時になっていません。' };
  }
  const endDate = parseJstBoundary(coupon.expires_at, true);
  if (endDate && nowMs > endDate.getTime()) {
    return { valid: false, error: 'このクーポンは有効期限が切れています。' };
  }

  const maxUses = Math.max(0, Number(coupon.max_uses) || 0);
  const usedCount = Math.max(0, Number(coupon.used_count) || 0);
  if (maxUses > 0 && usedCount >= maxUses) {
    return { valid: false, error: 'このクーポンは利用回数上限に達しました。' };
  }

  const allowedPlans = Array.isArray(coupon.allowed_plans) ? coupon.allowed_plans : [];
  if (planId && allowedPlans.length > 0 && !allowedPlans.includes(planId)) {
    return { valid: false, error: '現在選択中のプランにはこのクーポンを適用できません。' };
  }

  const safeBase = Math.max(0, Math.floor(Number(basePrice) || 0));
  const safeOpt = Math.max(0, Math.floor(Number(optionsPrice) || 0));
  const subtotal = safeBase + safeOpt;

  const minAmount = Math.max(0, Number(coupon.min_order_amount) || 0);
  if (minAmount > 0 && subtotal < minAmount) {
    return {
      valid: false,
      error: `このクーポンは合計 ¥${minAmount.toLocaleString()} 以上のご依頼からご利用いただけます。`,
    };
  }

  const targetAmount = coupon.apply_target === 'base_only' ? safeBase : subtotal;
  if (targetAmount <= 0) {
    return {
      valid: false,
      error: coupon.apply_target === 'base_only'
        ? '基本料金が ¥0 のため、基本料金対象クーポンは適用できません。'
        : '割引対象となる金額が ¥0 のため適用できません。',
    };
  }

  let discountAmount = 0;
  let badgeText = '';
  if (coupon.discount_type === 'percent') {
    const pct = Math.min(100, Math.max(0, Number(coupon.discount_value) || 0));
    discountAmount = Math.floor((targetAmount * pct) / 100);
    const maxDisc = Math.max(0, Number(coupon.max_discount) || 0);
    if (maxDisc > 0) {
      discountAmount = Math.min(discountAmount, maxDisc);
    }
    badgeText = `${pct}% OFF`;
  } else {
    const fixed = Math.max(0, Number(coupon.discount_value) || 0);
    discountAmount = Math.min(targetAmount, fixed);
    badgeText = `¥${fixed.toLocaleString()} OFF`;
  }

  discountAmount = Math.min(subtotal, Math.max(0, discountAmount));
  const finalTotal = Math.max(0, subtotal - discountAmount);
  const targetLabel = coupon.apply_target === 'base_only' ? '基本料金対象' : '合計金額対象';

  return {
    valid: true,
    code: coupon.code,
    title: coupon.title || badgeText,
    badgeText,
    targetLabel,
    discountAmount,
    subtotal,
    finalTotal,
    couponRule: {
      code: coupon.code,
      title: coupon.title || badgeText,
      discount_type: coupon.discount_type,
      discount_value: coupon.discount_value,
      max_discount: coupon.max_discount || 0,
      apply_target: coupon.apply_target,
      allowed_plans: allowedPlans,
      min_order_amount: minAmount,
    },
  };
}
