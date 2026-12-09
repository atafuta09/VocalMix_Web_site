import * as uploadInit from '../functions/api/upload/init.js';
import * as uploadComplete from '../functions/api/upload/complete.js';
import * as siteStatus from '../functions/api/status.js';
import * as discordInteractions from '../functions/api/discord/interactions.js';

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

    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      const contentType = assetRes.headers.get('Content-Type') || '';
      return applySecurityHeaders(assetRes, contentType.includes('text/html'));
    }

    return applySecurityHeaders(new Response('Not Found', { status: 404 }), false);
  },
};
