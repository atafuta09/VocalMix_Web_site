import {
  corsHeaders,
  createR2PresignedUrl,
  jsonResponse,
  sanitizeOrderId,
} from '../../_lib/r2-presign.js';

const DOWNLOAD_EXPIRES_SECONDS = 7 * 24 * 60 * 60; // 7 days

function formatSize(bytes) {
  const num = Number(bytes) || 0;
  if (num < 1024 * 1024) {
    return `${(num / 1024).toFixed(1)} KB`;
  }
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

function buildTrackListFields(files, totalBytes) {
  const fields = [];
  let chunk = '';
  let part = 1;
  const headerTitle = `収録音源（${files.length}件 / 元データ合計 ${formatSize(totalBytes)}）`;

  for (const entry of files) {
    const line = `• ${entry.name} (${formatSize(entry.size)})\n`;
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

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: corsHeaders() });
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
    return jsonResponse({ error: 'DISCORD_WEBHOOK_URL is not configured.' }, 500);
  }
  if (!R2_ACCOUNT_ID || !R2_BUCKET_NAME || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY) {
    return jsonResponse({ error: 'R2 environment variables are not configured.' }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: 'Invalid JSON payload.' }, 400);
  }

  const orderId = sanitizeOrderId(body?.orderId);
  const name = String(body?.name || '').trim();
  const contact = String(body?.contact || '').trim();
  const song = String(body?.song || '').trim();
  const bpm = String(body?.bpm || '未記入').trim();
  const deadline = String(body?.deadline || '（ご相談希望）').trim();
  const keyText = String(body?.keyText || 'なし（原曲キー）').trim();
  const options = String(body?.options || 'なし').trim();
  const totalPrice = Number(body?.totalPrice) || 0;
  const notes = String(body?.notes || '特になし').trim();
  const files = Array.isArray(body?.files) ? body.files : [];
  const zipFile = body?.zipFile && body.zipFile.key ? body.zipFile : null;

  if (!name || !contact || !song || (files.length === 0 && !zipFile)) {
    return jsonResponse({ error: 'Missing required order fields.' }, 400);
  }

  let fileFields = [];

  if (zipFile) {
    const zipName = String(zipFile.name || `${orderId}.zip`);
    const zipSize = Number(zipFile.size) || 0;
    const asciiFallback = zipName.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '') || `${orderId}.zip`;
    const disposition = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeRfc5987(zipName)}`;

    const zipDownloadUrl = await createR2PresignedUrl({
      method: 'GET',
      accountId: R2_ACCOUNT_ID,
      bucketName: R2_BUCKET_NAME,
      accessKeyId: R2_ACCESS_KEY_ID,
      secretAccessKey: R2_SECRET_ACCESS_KEY,
      objectKey: String(zipFile.key),
      expiresSeconds: DOWNLOAD_EXPIRES_SECONDS,
      extraQueryParams: [['response-content-disposition', disposition]],
    });

    const rawTotalBytes = files.reduce((acc, f) => acc + (Number(f?.size) || 0), 0);
    fileFields = [
      {
        name: '一括ダウンロード（ZIP・7日間有効）',
        value: `📦 [${zipName} (${formatSize(zipSize)})](${zipDownloadUrl})`,
        inline: false,
      },
      ...buildTrackListFields(
        files.map((f) => ({ name: String(f?.name || 'audio'), size: Number(f?.size) || 0 })),
        rawTotalBytes
      ),
    ];
  } else {
    const fileEntries = await Promise.all(
      files.map(async (file) => {
        const objectKey = String(file?.key || '');
        const downloadUrl = await createR2PresignedUrl({
          method: 'GET',
          accountId: R2_ACCOUNT_ID,
          bucketName: R2_BUCKET_NAME,
          accessKeyId: R2_ACCESS_KEY_ID,
          secretAccessKey: R2_SECRET_ACCESS_KEY,
          objectKey,
          expiresSeconds: DOWNLOAD_EXPIRES_SECONDS,
        });
        return {
          name: String(file?.name || objectKey.split('/').pop() || 'audio'),
          size: Number(file?.size) || 0,
          downloadUrl,
        };
      })
    );
    const totalBytes = fileEntries.reduce((acc, f) => acc + f.size, 0);
    fileFields = [
      {
        name: 'ファイル合計',
        value: `${fileEntries.length}件 / ${formatSize(totalBytes)}`,
        inline: false,
      },
      ...fileEntries.map((entry) => ({
        name: entry.name.slice(0, 256),
        value: `[ダウンロード (${formatSize(entry.size)})](${entry.downloadUrl})`,
        inline: false,
      })),
    ];
  }

  const embed = {
    title: `🎙️ 新規MIXご依頼受付 [${orderId}]`,
    color: 0xccff00,
    fields: [
      { name: 'お名前 / 活動名', value: name.slice(0, 256), inline: true },
      { name: 'ご連絡先', value: contact.slice(0, 256), inline: true },
      { name: '概算お見積もり', value: `¥${totalPrice.toLocaleString()} (税込)`, inline: true },
      { name: '楽曲名・本家様URL', value: song.slice(0, 1000), inline: false },
      { name: '楽曲のBPM', value: bpm.slice(0, 128), inline: true },
      { name: 'ご希望の納期', value: deadline.slice(0, 256), inline: true },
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
      embeds: [embed],
    }),
  });

  if (!discordRes.ok) {
    const errText = await discordRes.text().catch(() => '');
    return jsonResponse(
      { error: `Discord webhook failed (${discordRes.status})`, detail: errText.slice(0, 200) },
      502
    );
  }

  return jsonResponse({ ok: true, orderId });
}
