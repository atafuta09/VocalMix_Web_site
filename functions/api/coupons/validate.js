import { corsHeaders, getAllowedOrigin, jsonResponse, readJsonWithLimit } from '../../_lib/r2-presign.js';
import { evaluateCoupon, loadCouponsFromR2, normalizeCouponCode } from '../../_lib/coupons.js';

export async function onRequestOptions(context) {
  const { request, env } = context;
  const reqOrigin = request.headers.get('Origin');
  if (reqOrigin && !getAllowedOrigin(request, env)) {
    return new Response(null, { status: 403, headers: { Vary: 'Origin' } });
  }
  return new Response(null, { status: 204, headers: corsHeaders(request, env) });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const parsed = await readJsonWithLimit(request, 16384);
  if (!parsed.ok) {
    return jsonResponse({ valid: false, error: parsed.error }, parsed.status, request, env);
  }

  const body = parsed.data || {};
  const code = normalizeCouponCode(body.code);
  if (!code) {
    return jsonResponse(
      { valid: false, error: 'クーポンコードは3〜32文字の半角英数字・ハイフン・アンダースコアで入力してください。' },
      400,
      request,
      env
    );
  }

  const planId = String(body.planId || '').trim();
  const basePrice = Number(body.basePrice) || 0;
  const optionsPrice = Number(body.optionsPrice) || 0;

  try {
    const coupons = await loadCouponsFromR2(env);
    const coupon = coupons.find((c) => String(c?.code || '').toUpperCase() === code);
    const result = evaluateCoupon(coupon, { planId, basePrice, optionsPrice });
    if (!result.valid) {
      return jsonResponse({ valid: false, error: result.error }, 200, request, env);
    }
    return jsonResponse(result, 200, request, env);
  } catch (err) {
    return jsonResponse(
      { valid: false, error: err?.message || 'クーポン照合中にエラーが発生しました。' },
      500,
      request,
      env
    );
  }
}
