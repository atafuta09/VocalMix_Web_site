import * as uploadInit from '../functions/api/upload/init.js';
import * as uploadComplete from '../functions/api/upload/complete.js';
import * as siteStatus from '../functions/api/status.js';
import * as discordInteractions from '../functions/api/discord/interactions.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const context = { request, env, ctx };

    if (url.pathname === '/api/status') {
      if (request.method === 'OPTIONS') return siteStatus.onRequestOptions(context);
      if (request.method === 'GET') return siteStatus.onRequestGet(context);
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (url.pathname === '/api/discord/interactions') {
      if (request.method === 'POST') return discordInteractions.onRequestPost(context);
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (url.pathname === '/api/upload/init') {
      if (request.method === 'OPTIONS') return uploadInit.onRequestOptions(context);
      if (request.method === 'POST') return uploadInit.onRequestPost(context);
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (url.pathname === '/api/upload/complete') {
      if (request.method === 'OPTIONS') return uploadComplete.onRequestOptions(context);
      if (request.method === 'POST') return uploadComplete.onRequestPost(context);
      return new Response('Method Not Allowed', { status: 405 });
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  },
};
