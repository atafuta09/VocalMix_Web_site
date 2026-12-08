import {
  ALLOWED_EXTENSIONS,
  MAX_FILE_COUNT,
  MAX_TOTAL_BYTES,
  corsHeaders,
  createR2PresignedUrl,
  getCommissionStatus,
  getExtension,
  jsonResponse,
  sanitizeFileName,
  sanitizeOrderId,
} from '../../_lib/r2-presign.js';

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function onRequestPost(context) {
  const { request, env } = context;

  const { R2_ACCOUNT_ID, R2_BUCKET_NAME, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY } = env;
  if (!R2_ACCOUNT_ID || !R2_BUCKET_NAME || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
    return jsonResponse({ error: 'R2 environment variables are not configured.' }, 500);
  }

  const currentStatus = await getCommissionStatus(env);
  if (currentStatus.status === 'closed') {
    return jsonResponse({ error: '現在新規のご依頼受付を休止しております。' }, 403);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON payload.' }, 400);
  }

  const files = Array.isArray(body?.files) ? body.files : [];
  if (files.length === 0) {
    return jsonResponse({ error: 'At least one file is required.' }, 400);
  }
  if (files.length > MAX_FILE_COUNT) {
    return jsonResponse({ error: `Too many files (max ${MAX_FILE_COUNT}).` }, 400);
  }

  let totalBytes = 0;
  for (const file of files) {
    const ext = getExtension(file?.name);
    const size = Number(file?.size);
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return jsonResponse({ error: `Unsupported file type: ${file?.name || 'unknown'}` }, 400);
    }
    if (!Number.isFinite(size) || size <= 0) {
      return jsonResponse({ error: `Invalid file size: ${file?.name || 'unknown'}` }, 400);
    }
    totalBytes += size;
  }

  if (totalBytes > MAX_TOTAL_BYTES) {
    return jsonResponse({ error: 'Total upload size exceeds 1 GB limit.' }, 400);
  }

  const orderId = sanitizeOrderId(body?.orderId);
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

  return jsonResponse({ orderId, uploads });
}
