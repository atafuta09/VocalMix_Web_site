import {
  MAX_TOTAL_BYTES,
  corsHeaders,
  createR2PresignedUrl,
  getAllowedOrigin,
  getCommissionStatus,
  headR2Object,
  isValidOrderObjectKey,
  jsonResponse,
  readJsonWithLimit,
  sanitizeOrderId,
  verifyUploadToken,
} from '../../_lib/r2-presign.js';
import {
  evaluateCoupon,
  loadCouponsFromR2,
  normalizeCouponCode,
  saveCouponsToR2,
} from '../../_lib/coupons.js';

const DOWNLOAD_EXPIRES_SECONDS = 7 * 24 * 60 * 60; // 7 days
const TICKET_ID_REGEX = /^KS-\d{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}$/;

function formatSize(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024 * 1024) {
    return `${(num / 1024).toFixed(1)} KB`;
  }
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

function sanitizeMarkdownLabel(str) {
  return String(str || '')
    .replace(/[\[\]()\r\n*`]/g, '_')
    .slice(0, 140);
}

function buildTrackListFields(files, totalBytes) {
  const fields = [];
  let chunk = '';
  let part = 1;
  const headerTitle = `収録音源（${files.length}件 / 元データ合計 ${formatSize(totalBytes)}）`;

  for (const entry of files) {
    const line = `• ${sanitizeMarkdownLabel(entry.name)} (${formatSize(entry.size)})\n`;
    if ((chunk + line).length > 980 && chunk.length > 0) {
      fields.push({
        name: part === 1 ? headerTitle : `収録音源（続き ${part}）`,
        value: chunk.trim(),
        inline: false,
      });
      chunk = line;
      part += 1;
    } else {
      chunk += line;
    }
  }

  if (chunk.length > 0) {
    fields.push({
      name: part === 1 ? headerTitle : `収録音源（続き ${part}）`,
      value: chunk.trim(),
      inline: false,
    });
  }

  return fields;
}

function encodeRfc5987(str) {
  return encodeURIComponent(str).replace(/[!'()*]/g, (c) =>
    '%' + c.charCodeAt(0).toString(16).toUpperCase()
  );
}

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

  const {
    DISCORD_WEBHOOK_URL,
    R2_ACCOUNT_ID,
    R2_BUCKET_NAME,
    R2_ACCESS_KEY_ID,
    R2_SECRET_ACCESS_KEY,
  } = env;

  if (!DISCORD_WEBHOOK_URL) {
    return jsonResponse({ error: 'DISCORD_WEBHOOK_URL is not configured.' }, 500, request, env);
  }
  if (!R2_ACCOUNT_ID || !R2_BUCKET_NAME || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
    return jsonResponse({ error: 'R2 environment variables are not configured.' }, 500, request, env);
  }

  const currentStatus = await getCommissionStatus(env);
  if (currentStatus.status === 'maintenance') {
    return jsonResponse({ error: '現在メンテナンス中のため、ご依頼を受け付けておりません。' }, 503, request, env);
  }
  if (currentStatus.status === 'closed') {
    return jsonResponse({ error: '現在新規のご依頼受付を休止しております。' }, 403, request, env);
  }

  const parsed = await readJsonWithLimit(request, 65536);
  if (!parsed.ok) {
    return jsonResponse({ error: parsed.error }, parsed.status, request, env);
  }
  const body = parsed.data;

  const orderId = sanitizeOrderId(body?.orderId);
  const orderMode = String(body?.orderMode || 'normal').trim();
  const ticketId = String(body?.ticketId || '').trim().toUpperCase();
  const name = String(body?.name || '').trim();
  const contact = String(body?.contact || '').trim();
  const rawSong = String(body?.song || '').trim();
  const isTicketPurchase = orderMode === 'ticket_purchase';
  const isTicketUse = orderMode === 'ticket_use';
  const song = rawSong || (isTicketPurchase ? '（回数券購入のみ・楽曲未定）' : '');
  const bpm = String(body?.bpm || '未記入').trim();
  const deadline = String(body?.deadline || '（ご相談希望）').trim();
  const plan = String(body?.plan || 'フルコーラス（¥10,000）').trim();
  const keyText = String(body?.keyText || 'なし（原曲キー）').trim();
  const options = String(body?.options || 'なし').trim();
  const totalPrice = Number(body?.totalPrice) || 0;
  const planId = String(body?.planId || '').trim();
  const basePrice = Number(body?.basePrice) || 0;
  const optionsPrice = Number(body?.optionsPrice) || 0;
  const rawCouponCode = String(body?.couponCode || '').trim();
  const notes = String(body?.notes || '特になし').trim();
  const files = Array.isArray(body?.files) ? body.files : [];
  const zipFile = body?.zipFile && body.zipFile.key ? body.zipFile : null;

  if (isTicketUse && !TICKET_ID_REGEX.test(ticketId)) {
    return jsonResponse({ error: '有効な回数券チケットID（KS-YYMM-XXXX）を入力してください。' }, 400, request, env);
  }

  let appliedCoupon = null;
  let couponListCache = null;
  let couponIndex = -1;
  if (rawCouponCode) {
    const normalizedCode = normalizeCouponCode(rawCouponCode);
    if (!normalizedCode) {
      return jsonResponse({ error: '無効なクーポンコード形式です。' }, 400, request, env);
    }
    couponListCache = await loadCouponsFromR2(env);
    couponIndex = couponListCache.findIndex((c) => String(c?.code || '').toUpperCase() === normalizedCode);
    const evalResult = evaluateCoupon(couponIndex >= 0 ? couponListCache[couponIndex] : null, {
      planId,
      basePrice,
      optionsPrice,
    });
    if (!evalResult.valid) {
      return jsonResponse({ error: evalResult.error }, 400, request, env);
    }
    appliedCoupon = evalResult;
  }

  if (isTicketPurchase && files.length === 0 && !zipFile) {
    if (!name || !contact) {
      return jsonResponse({ error: 'Missing required ticket purchase fields.' }, 400, request, env);
    }
  } else if (!name || !contact || !song || (files.length === 0 && !zipFile)) {
    return jsonResponse({ error: 'Missing required order fields.' }, 400, request, env);
  }

  // Verify HMAC-signed uploadToken issued by /api/upload/init
  const tokenCheck = await verifyUploadToken(env, body?.uploadToken);
  if (!tokenCheck.ok) {
    return jsonResponse({ error: tokenCheck.error }, 403, request, env);
  }
  const tokenPayload = tokenCheck.payload;
  if (tokenPayload.orderId !== orderId || !Array.isArray(tokenPayload.keys)) {
    return jsonResponse({ error: 'Upload token order mismatch.' }, 403, request, env);
  }
  const allowedKeys = new Set(tokenPayload.keys);

  let fileFields = [];

  if (isTicketPurchase && files.length === 0 && !zipFile) {
    fileFields = [
      {
        name: '添付音源',
        value: 'なし（回数券のみご購入）',
        inline: false,
      },
    ];
  } else if (zipFile) {
    const zipKey = String(zipFile.key);
    if (!isValidOrderObjectKey(zipKey, orderId) || !allowedKeys.has(zipKey)) {
      return jsonResponse({ error: 'Unauthorized or invalid object key.' }, 403, request, env);
    }

    const headInfo = await headR2Object(env, zipKey);
    if (!headInfo.exists || headInfo.size <= 0 || headInfo.size > MAX_TOTAL_BYTES) {
      return jsonResponse({ error: 'Uploaded file was not found in storage.' }, 400, request, env);
    }

    const zipName = String(zipFile.name || `${orderId}.zip`);
    const asciiFallback = zipName.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '') || `${orderId}.zip`;
    const disposition = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeRfc5987(zipName)}`;

    const zipDownloadUrl = await createR2PresignedUrl({
      method: 'GET',
      accountId: R2_ACCOUNT_ID,
      bucketName: R2_BUCKET_NAME,
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
      objectKey: zipKey,
      expiresSeconds: DOWNLOAD_EXPIRES_SECONDS,
      extraQueryParams: [['response-content-disposition', disposition]],
    });

    const rawTotalBytes = files.reduce((acc, f) => acc + (Number(f?.size) || 0), 0);
    fileFields = [
      {
        name: '一括ダウンロード（ZIP・7日間有効）',
        value: `📦 [${sanitizeMarkdownLabel(zipName)} (${formatSize(headInfo.size)})](${zipDownloadUrl})`,
        inline: false,
      },
      ...buildTrackListFields(
        files.map((f) => ({ name: String(f?.name || 'audio'), size: Number(f?.size) || 0 })),
        rawTotalBytes
      ),
    ];
  } else {
    const verifiedEntries = [];
    let verifiedTotalBytes = 0;

    for (const file of files) {
      const objectKey = String(file?.key || '');
      if (!isValidOrderObjectKey(objectKey, orderId) || !allowedKeys.has(objectKey)) {
        return jsonResponse({ error: 'Unauthorized or invalid object key.' }, 403, request, env);
      }
      const headInfo = await headR2Object(env, objectKey);
      if (!headInfo.exists || headInfo.size <= 0) {
        return jsonResponse({ error: 'Uploaded file was not found in storage.' }, 400, request, env);
      }
      verifiedTotalBytes += headInfo.size;
      if (verifiedTotalBytes > MAX_TOTAL_BYTES) {
        return jsonResponse({ error: 'Total upload size exceeds 1 GB limit.' }, 400, request, env);
      }
      const downloadUrl = await createR2PresignedUrl({
        method: 'GET',
        accountId: R2_ACCOUNT_ID,
        bucketName: R2_BUCKET_NAME,
        accessKeyId: R2_ACCESS_KEY_ID,
        secretAccessKey: R2_SECRET_ACCESS_KEY,
        objectKey,
        expiresSeconds: DOWNLOAD_EXPIRES_SECONDS,
      });
      verifiedEntries.push({
        name: String(file?.name || objectKey.split('/').pop() || 'audio'),
        size: headInfo.size,
        downloadUrl,
      });
    }

    fileFields = [
      {
        name: 'ファイル合計',
        value: `${verifiedEntries.length}件 / ${formatSize(verifiedTotalBytes)}`,
        inline: false,
      },
      ...verifiedEntries.map((entry) => ({
        name: sanitizeMarkdownLabel(entry.name).slice(0, 256),
        value: `[ダウンロード (${formatSize(entry.size)})](${entry.downloadUrl})`,
        inline: false,
      })),
    ];
  }

  const embedTitle = isTicketPurchase
    ? `🎟️ 回数券ご購入お申し込み [${orderId}]`
    : (isTicketUse ? `🎟️ 回数券ご利用MIXご依頼 [${orderId}]` : `🎙️ 新規MIXご依頼受付 [${orderId}]`);

  const extraTicketFields = isTicketUse
    ? [{ name: '🎟️ 利用チケットID', value: `${ticketId}（回数券 1回分消化）`, inline: false }]
    : [];

  const extraCouponFields = appliedCoupon
    ? [{
        name: '🏷️ 適用クーポン',
        value: `${appliedCoupon.code}（${appliedCoupon.badgeText} / -¥${appliedCoupon.discountAmount.toLocaleString()} / ${appliedCoupon.targetLabel}）`,
        inline: false,
      }]
    : [];

  const finalEstimateValue = appliedCoupon
    ? `¥${appliedCoupon.finalTotal.toLocaleString()} (税込 / 割引前 ¥${appliedCoupon.subtotal.toLocaleString()})`
    : `¥${totalPrice.toLocaleString()} (税込)`;

  const embed = {
    title: embedTitle,
    color: 0xccff00,
    fields: [
      { name: 'お名前 / 活動名', value: name.slice(0, 256), inline: true },
      { name: 'ご連絡先', value: contact.slice(0, 256), inline: true },
      { name: '概算お見積もり', value: finalEstimateValue, inline: true },
      ...extraTicketFields,
      ...extraCouponFields,
      { name: '楽曲名・本家様URL', value: song.slice(0, 1000), inline: false },
      { name: '楽曲のBPM', value: bpm.slice(0, 128), inline: true },
      { name: 'ご希望の納期', value: deadline.slice(0, 256), inline: true },
      { name: 'ご希望のプラン', value: plan.slice(0, 128), inline: true },
      { name: 'キー変更', value: keyText.slice(0, 256), inline: true },
      { name: 'オプション', value: options.slice(0, 512), inline: false },
      { name: 'その他ご要望', value: notes.slice(0, 1000), inline: false },
      ...fileFields,
    ],
    footer: { text: 'KITAGAWA-SUNAME // VOCAL MIX ARCHIVE' },
    timestamp: new Date().toISOString(),
  };

  const discordRes = await fetch(DISCORD_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: 'KITAGAWA-SUNAME // ORDER SYSTEM',
      allowed_mentions: { parse: [] },
      embeds: [embed],
    }),
  });

  if (!discordRes.ok) {
    return jsonResponse({ error: 'Notification delivery failed.' }, 502, request, env);
  }

  if (appliedCoupon && couponListCache && couponIndex >= 0) {
    try {
      const target = couponListCache[couponIndex];
      target.used_count = (Number(target.used_count) || 0) + 1;
      target.updated_at = new Date().toISOString();
      if (!Array.isArray(target.usage_logs)) target.usage_logs = [];
      target.usage_logs.unshift({
        used_at: new Date().toISOString().slice(0, 10),
        order_id: orderId,
        client_name: name.slice(0, 80),
        plan_id: planId || plan.slice(0, 64),
        discount_amount: appliedCoupon.discountAmount,
      });
      await saveCouponsToR2(env, couponListCache);
    } catch (err) {
      console.error('Failed to update coupon usage count:', err);
    }
  }

  return jsonResponse({ ok: true, orderId, appliedCoupon }, 200, request, env);
}
