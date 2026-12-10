import { readJsonWithLimit } from '../../_lib/r2-presign.js';
import {
  loadCouponsFromR2,
  normalizeCouponCode,
  sanitizeCouponInput,
  saveCouponsToR2,
  verifyAdminSecret,
} from '../../_lib/coupons.js';

function adminCorsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Secret',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
  };
}

function adminJson(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...adminCorsHeaders(),
    },
  });
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: adminCorsHeaders() });
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = await verifyAdminSecret(request, env);
  if (!auth.ok) {
    return adminJson({ ok: false, error: auth.error }, auth.status);
  }
  try {
    const coupons = await loadCouponsFromR2(env);
    return adminJson({ ok: true, coupons }, 200);
  } catch (err) {
    return adminJson({ ok: false, error: err?.message || 'クーポン一覧の取得に失敗しました。' }, 500);
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const auth = await verifyAdminSecret(request, env);
  if (!auth.ok) {
    return adminJson({ ok: false, error: auth.error }, auth.status);
  }

  const parsed = await readJsonWithLimit(request, 131072);
  if (!parsed.ok) {
    return adminJson({ ok: false, error: parsed.error }, parsed.status);
  }

  const body = parsed.data || {};
  const action = String(body.action || 'upsert').trim();

  try {
    const coupons = await loadCouponsFromR2(env);

    if (action === 'toggle') {
      const code = normalizeCouponCode(body.code);
      const idx = coupons.findIndex((c) => String(c?.code || '').toUpperCase() === code);
      if (idx === -1) {
        return adminJson({ ok: false, error: '対象のクーポンが見つかりません。' }, 404);
      }
      coupons[idx].enabled = Boolean(body.enabled);
      coupons[idx].updated_at = new Date().toISOString();
      await saveCouponsToR2(env, coupons);
      return adminJson({ ok: true, coupon: coupons[idx], coupons }, 200);
    }

    if (action === 'upsert') {
      const incoming = body.coupon || {};
      const normCode = normalizeCouponCode(incoming.code);
      const existingIdx = normCode
        ? coupons.findIndex((c) => String(c?.code || '').toUpperCase() === normCode)
        : -1;
      const existing = existingIdx >= 0 ? coupons[existingIdx] : null;

      const sanitized = sanitizeCouponInput(incoming, existing);
      if (!sanitized.ok) {
        return adminJson({ ok: false, error: sanitized.error }, 400);
      }

      if (existingIdx >= 0) {
        coupons[existingIdx] = sanitized.coupon;
      } else {
        coupons.unshift(sanitized.coupon);
      }
      await saveCouponsToR2(env, coupons);
      return adminJson({ ok: true, coupon: sanitized.coupon, coupons }, 200);
    }

    return adminJson({ ok: false, error: `Unknown action: ${action}` }, 400);
  } catch (err) {
    return adminJson({ ok: false, error: err?.message || 'クーポンの保存に失敗しました。' }, 500);
  }
}

export async function onRequestDelete(context) {
  const { request, env } = context;
  const auth = await verifyAdminSecret(request, env);
  if (!auth.ok) {
    return adminJson({ ok: false, error: auth.error }, auth.status);
  }

  const url = new URL(request.url);
  const code = normalizeCouponCode(url.searchParams.get('code'));
  if (!code) {
    return adminJson({ ok: false, error: '削除するクーポンコードを指定してください。' }, 400);
  }

  try {
    const coupons = await loadCouponsFromR2(env);
    const next = coupons.filter((c) => String(c?.code || '').toUpperCase() !== code);
    if (next.length === coupons.length) {
      return adminJson({ ok: false, error: '対象のクーポンが見つかりません。' }, 404);
    }
    await saveCouponsToR2(env, next);
    return adminJson({ ok: true, coupons: next }, 200);
  } catch (err) {
    return adminJson({ ok: false, error: err?.message || 'クーポンの削除に失敗しました。' }, 500);
  }
}
