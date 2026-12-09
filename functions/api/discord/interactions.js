import {
  VALID_COMMISSION_STATUSES,
  getCommissionStatus,
  setCommissionStatus,
} from '../../_lib/r2-presign.js';

const STATUS_LABELS = {
  open: '受付中 / OPEN',
  limited: '残りわずか / LIMITED',
  closed: '受付休止中 / CLOSED',
  maintenance: 'メンテナンス中 / MAINTENANCE',
};

function hexToBytes(hex) {
  const clean = String(hex || '').trim();
  if (!clean || clean.length % 2 !== 0) return null;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < clean.length; i += 2) {
    const byte = parseInt(clean.slice(i, i + 2), 16);
    if (Number.isNaN(byte)) return null;
    bytes[i / 2] = byte;
  }
  return bytes;
}

async function importEd25519Key(publicKeyBytes) {
  try {
    return await crypto.subtle.importKey(
      'raw',
      publicKeyBytes,
      { name: 'Ed25519' },
      false,
      ['verify']
    );
  } catch {
    return crypto.subtle.importKey(
      'raw',
      publicKeyBytes,
      { name: 'NODE-ED25519', namedCurve: 'NODE-ED25519' },
      false,
      ['verify']
    );
  }
}

async function verifyDiscordSignature(request, rawBody, publicKeyHex) {
  const signatureHex = request.headers.get('X-Signature-Ed25519');
  const timestamp = request.headers.get('X-Signature-Timestamp');
  if (!signatureHex || !timestamp || !publicKeyHex) return false;

  const publicKeyBytes = hexToBytes(publicKeyHex);
  const signatureBytes = hexToBytes(signatureHex);
  if (!publicKeyBytes || !signatureBytes) return false;

  try {
    const key = await importEd25519Key(publicKeyBytes);
    const message = new TextEncoder().encode(timestamp + rawBody);
    return await crypto.subtle.verify('Ed25519', key, signatureBytes, message);
  } catch {
    try {
      const key = await importEd25519Key(publicKeyBytes);
      const message = new TextEncoder().encode(timestamp + rawBody);
      return await crypto.subtle.verify('NODE-ED25519', key, signatureBytes, message);
    } catch {
      return false;
    }
  }
}

function discordJson(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;

  if (!env.DISCORD_PUBLIC_KEY) {
    return new Response('DISCORD_PUBLIC_KEY is not configured.', { status: 500 });
  }

  const rawBody = await request.text();
  const isValid = await verifyDiscordSignature(request, rawBody, env.DISCORD_PUBLIC_KEY);
  if (!isValid) {
    return new Response('Invalid request signature.', { status: 401 });
  }

  let interaction;
  try {
    interaction = JSON.parse(rawBody);
  } catch {
    return new Response('Invalid JSON.', { status: 400 });
  }

  // Type 1: Discord PING verification
  if (interaction.type === 1) {
    return discordJson({ type: 1 });
  }

  // Type 2: Slash Command
  if (interaction.type === 2 && interaction.data?.name === 'status') {
    const userId = String(interaction.member?.user?.id || interaction.user?.id || '');

    if (env.DISCORD_OWNER_ID) {
      const allowedIds = String(env.DISCORD_OWNER_ID)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (allowedIds.length > 0 && !allowedIds.includes(userId)) {
        return discordJson({
          type: 4,
          data: {
            content: '⛔ このコマンドはサイト管理者のみ実行できます。',
            flags: 64,
          },
        });
      }
    }

    const stateOption = Array.isArray(interaction.data?.options)
      ? interaction.data.options.find((opt) => opt.name === 'state')
      : null;

    if (!stateOption || !stateOption.value) {
      const current = await getCommissionStatus(env);
      const label = STATUS_LABELS[current.status] || STATUS_LABELS.open;
      return discordJson({
        type: 4,
        data: {
          content: `現在の受付状態：**${label}**`,
          flags: 64,
        },
      });
    }

    const nextStatus = String(stateOption.value).toLowerCase();
    if (!VALID_COMMISSION_STATUSES.has(nextStatus)) {
      return discordJson({
        type: 4,
        data: {
          content: '⚠️ 無効なステータスです（`open` / `limited` / `closed` / `maintenance` を指定してください）。',
          flags: 64,
        },
      });
    }

    try {
      await setCommissionStatus(env, nextStatus, userId);
      const label = STATUS_LABELS[nextStatus];
      let note = '\n（サイトの依頼受付は有効です）';
      if (nextStatus === 'closed') {
        note = '\n（サイトの送信ボタンも「受付休止中」としてロックされました）';
      } else if (nextStatus === 'maintenance') {
        note = '\n（Webサイト全体にメンテナンス画面が表示され、依頼APIも停止しました）';
      }

      return discordJson({
        type: 4,
        data: {
          content: `✅ 受付状態を **${label}** に更新しました！${note}`,
        },
      });
    } catch (err) {
      return discordJson({
        type: 4,
        data: {
          content: `❌ 状態の更新に失敗しました：${err?.message || 'Unknown error'}`,
          flags: 64,
        },
      });
    }
  }

  return discordJson({
    type: 4,
    data: {
      content: '未対応のコマンドです。',
      flags: 64,
    },
  });
}
