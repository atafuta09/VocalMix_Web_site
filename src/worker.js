import * as uploadInit from '../functions/api/upload/init.js';
import * as uploadComplete from '../functions/api/upload/complete.js';
import * as siteStatus from '../functions/api/status.js';
import * as discordInteractions from '../functions/api/discord/interactions.js';
import * as couponsValidate from '../functions/api/coupons/validate.js';
import * as couponsAdmin from '../functions/api/coupons/admin.js';
import { getCommissionStatus } from '../functions/_lib/r2-presign.js';

const MAINTENANCE_HTML = `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>UNDER MAINTENANCE // KITAGAWA-SUNAME VOCAL MIX ARCHIVE</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@500;700;800&family=Noto+Sans+JP:wght@500;700;900&family=Syne:wght@800&display=swap" rel="stylesheet" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      background: #F5F5F3;
      color: #0E0E0E;
      font-family: 'Noto Sans JP', sans-serif;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
    }
    .card {
      max-width: 680px;
      width: 100%;
      background: #FFFFFF;
      border: 1px solid #0E0E0E;
      box-shadow: 8px 8px 0 #0E0E0E;
    }
    .bar {
      background: #0E0E0E;
      color: #CCFF00;
      padding: 12px 20px;
      font-family: 'JetBrains Mono', monospace;
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.12em;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .body { padding: 36px 28px; }
    .badge {
      display: inline-block;
      background: #CCFF00;
      border: 1px solid #0E0E0E;
      padding: 4px 10px;
      font-family: 'JetBrains Mono', monospace;
      font-size: 11px;
      font-weight: 800;
      margin-bottom: 18px;
    }
    h1 {
      font-family: 'Syne', sans-serif;
      font-size: clamp(1.8rem, 5vw, 3rem);
      line-height: 1.05;
      margin-bottom: 16px;
      letter-spacing: -0.02em;
    }
    p {
      font-size: 14px;
      line-height: 1.8;
      color: #555555;
      margin-bottom: 24px;
    }
    .cta {
      display: inline-block;
      background: #0E0E0E;
      color: #CCFF00;
      text-decoration: none;
      padding: 12px 20px;
      font-family: 'JetBrains Mono', monospace;
      font-size: 12px;
      font-weight: 700;
      border: 1px solid #0E0E0E;
    }
    .cta:hover { background: #CCFF00; color: #0E0E0E; }
  </style>
</head>
<body>
  <main class="card">
    <div class="bar">
      <span>KITAGAWA-SUNAME // VOCAL MIX ARCHIVE</span>
      <span>STATUS: MAINTENANCE</span>
    </div>
    <div class="body">
      <div class="badge">503 // UNDER MAINTENANCE</div>
      <h1>MAINTENANCE<br />IN PROGRESS</h1>
      <p>
        現在、サイトおよび受付システムのメンテナンスを行っております。<br />
        作業完了までしばらくお待ちください。お急ぎのご相談は X（@kitagawasuname）の DM にて承っております。
      </p>
      <a class="cta" href="https://x.com/kitagawasuname" target="_blank" rel="noopener noreferrer">
        X (@kitagawasuname) ↗
      </a>
    </div>
  </main>
</body>
</html>`;

const BASE_SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};

const HTML_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://cdn.tailwindcss.com https://challenges.cloudflare.com",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: https:",
  "connect-src 'self' https://*.r2.cloudflarestorage.com https://challenges.cloudflare.com",
  "frame-src https://challenges.cloudflare.com",
  "frame-ancestors 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

function applySecurityHeaders(response, isHtml = false) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(BASE_SECURITY_HEADERS)) {
    headers.set(key, value);
  }
  if (isHtml) {
    headers.set('Content-Security-Policy', HTML_CSP);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const context = { request, env, ctx };

    if (url.pathname === '/api/status') {
      let res;
      if (request.method === 'OPTIONS') res = await siteStatus.onRequestOptions(context);
      else if (request.method === 'GET') res = await siteStatus.onRequestGet(context);
      else res = new Response('Method Not Allowed', { status: 405 });
      return applySecurityHeaders(res, false);
    }

    if (url.pathname === '/api/discord/interactions') {
      const res =
        request.method === 'POST'
          ? await discordInteractions.onRequestPost(context)
          : new Response('Method Not Allowed', { status: 405 });
      return applySecurityHeaders(res, false);
    }

    if (url.pathname === '/api/upload/init') {
      let res;
      if (request.method === 'OPTIONS') res = await uploadInit.onRequestOptions(context);
      else if (request.method === 'POST') res = await uploadInit.onRequestPost(context);
      else res = new Response('Method Not Allowed', { status: 405 });
      return applySecurityHeaders(res, false);
    }

    if (url.pathname === '/api/upload/complete') {
      let res;
      if (request.method === 'OPTIONS') res = await uploadComplete.onRequestOptions(context);
      else if (request.method === 'POST') res = await uploadComplete.onRequestPost(context);
      else res = new Response('Method Not Allowed', { status: 405 });
      return applySecurityHeaders(res, false);
    }

    if (url.pathname === '/api/coupons/validate') {
      let res;
      if (request.method === 'OPTIONS') res = await couponsValidate.onRequestOptions(context);
      else if (request.method === 'POST') res = await couponsValidate.onRequestPost(context);
      else res = new Response('Method Not Allowed', { status: 405 });
      return applySecurityHeaders(res, false);
    }

    if (url.pathname === '/api/coupons/admin') {
      let res;
      if (request.method === 'OPTIONS') res = await couponsAdmin.onRequestOptions(context);
      else if (request.method === 'GET') res = await couponsAdmin.onRequestGet(context);
      else if (request.method === 'POST') res = await couponsAdmin.onRequestPost(context);
      else if (request.method === 'DELETE') res = await couponsAdmin.onRequestDelete(context);
      else res = new Response('Method Not Allowed', { status: 405 });
      return applySecurityHeaders(res, false);
    }

    if (env.ASSETS) {
      if (url.pathname === '/' || url.pathname === '/index.html') {
        const currentStatus = await getCommissionStatus(env);
        if (currentStatus.status === 'maintenance') {
          const maintRes = new Response(MAINTENANCE_HTML, {
            status: 503,
            headers: {
              'Content-Type': 'text/html; charset=utf-8',
              'Cache-Control': 'no-store, no-cache, must-revalidate',
              'Retry-After': '1800',
            },
          });
          return applySecurityHeaders(maintRes, true);
        }
      }
      const assetRes = await env.ASSETS.fetch(request);
      const contentType = assetRes.headers.get('Content-Type') || '';
      return applySecurityHeaders(assetRes, contentType.includes('text/html'));
    }

    return applySecurityHeaders(new Response('Not Found', { status: 404 }), false);
  },
};
