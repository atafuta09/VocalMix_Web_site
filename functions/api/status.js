import { corsHeaders, getAllowedOrigin, getCommissionStatus } from '../_lib/r2-presign.js';

export async function onRequestOptions(context) {
  const { request, env } = context;
  const reqOrigin = request.headers.get('Origin');
  if (reqOrigin && !getAllowedOrigin(request, env)) {
    return new Response(null, { status: 403, headers: { Vary: 'Origin' } });
  }
  return new Response(null, { status: 204, headers: corsHeaders(request, env, 'GET, OPTIONS') });
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const data = await getCommissionStatus(env);
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      ...corsHeaders(request, env, 'GET, OPTIONS'),
    },
  });
}
