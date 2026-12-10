import {
  ALLOWED_EXTENSIONS,
  MAX_FILE_COUNT,
  MAX_TOTAL_BYTES,
  corsHeaders,
  createR2PresignedUrl,
  createUploadToken,
  getAllowedOrigin,
  getCommissionStatus,
  getExtension,
  jsonResponse,
  readJsonWithLimit,
  sanitizeFileName,
  sanitizeOrderId,
} from '../../_lib/r2-presign.js';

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

  const { R2_ACCOUNT_ID, R2_BUCKET_NAME, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = env;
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

  // Optional Cloudflare Turnstile verification (active automatically once TURNSTILE_SECRET_KEY is set)
  if (env.TURNSTILE_SECRET_KEY) {
    const token = String(body?.turnstileToken || '').trim();
    if (!token) {
      return jsonResponse({ error: '人間確認（Turnstile）を完了してください。' }, 403, request, env);
    }
    const formData = new URLSearchParams();
    formData.set('secret', env.TURNSTILE_SECRET_KEY);
    formData.set('response', token);
    const clientIp = request.headers.get('CF-Connecting-IP');
    if (clientIp) formData.set('remoteip', clientIp);

    const verifyRes = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: formData,
    });
    const verifyData = await verifyRes.json().catch(() => ({ success: false }));
    if (!verifyRes.ok || !verifyData.success) {
      return jsonResponse({ error: 'Bot対策検証に失敗しました。ページを再読み込みしてお試しください。' }, 403, request, env);
    }
  }

  const orderMode = String(body?.orderMode || 'normal').trim();
  const files = Array.isArray(body?.files) ? body.files : [];
  const orderId = sanitizeOrderId(body?.orderId);

  if (orderMode === 'ticket_purchase' && files.length === 0) {
    const uploadToken = await createUploadToken(env, {
      orderId,
      keys: [],
      ttlSeconds: 1800,
    });
    return jsonResponse({ orderId, uploads: [], uploadToken }, 200, request, env);
  }

  if (files.length === 0) {
    return jsonResponse({ error: 'At least one file is required.' }, 400, request, env);
  }
  if (files.length > MAX_FILE_COUNT) {
    return jsonResponse({ error: `Too many files (max ${MAX_FILE_COUNT}).` }, 400, request, env);
  }

  let totalBytes = 0;
  for (const file of files) {
    const ext = getExtension(file?.name);
    const size = Number(file?.size);
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return jsonResponse({ error: `Unsupported file type: ${file?.name || 'unknown'}` }, 400, request, env);
    }
    if (!Number.isFinite(size) || size <= 0) {
      return jsonResponse({ error: `Invalid file size: ${file?.name || 'unknown'}` }, 400, request, env);
    }
    totalBytes += size;
  }

  if (totalBytes > MAX_TOTAL_BYTES) {
    return jsonResponse({ error: 'Total upload size exceeds 1 GB limit.' }, 400, request, env);
  }

  const year = new Date().getUTCFullYear();
  const isSingleZip = files.length === 1 && getExtension(files[0].name) === 'zip';

  const uploads = await Promise.all(
    files.map(async (file, index) => {
      const safeName = sanitizeFileName(file.name);
      const key = isSingleZip
        ? `orders/${year}/${orderId}/${safeName}`
        : `orders/${year}/${orderId}/${String(index + 1).padStart(2, '0')}_${safeName}`;
      const uploadUrl = await createR2PresignedUrl({
        method: 'PUT',
        accountId: R2_ACCOUNT_ID,
        bucketName: R2_BUCKET_NAME,
        accessKeyId: R2_ACCESS_KEY_ID,
        secretAccessKey: R2_SECRET_ACCESS_KEY,
        objectKey: key,
        expiresSeconds: 900, // 15 minutes
      });
      return {
        name: file.name,
        size: Number(file.size),
        key,
        uploadUrl,
      };
    })
  );

  const uploadToken = await createUploadToken(env, {
    orderId,
    keys: uploads.map((u) => u.key),
    ttlSeconds: 1800,
  });

  return jsonResponse({ orderId, uploads, uploadToken }, 200, request, env);
}
