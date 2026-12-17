// Cloudflare Worker entry: /api/* goes to the API, everything else is served from ./public (static assets).
import { handle } from '../functions/_lib/app.js';

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname.startsWith('/api/')) return handle(request, env);
    return env.ASSETS.fetch(request);
  },
};
