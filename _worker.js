/**
 * Cloudflare Worker / Pages Function (_worker.js) for Bad Bentheim Vuurwerkweer (v7)
 * Works on both Cloudflare Workers Static Assets (via wrangler.jsonc) and Cloudflare Pages.
 * Proxies /api/radar, /api/metno, and /api/tiles/{z}/{x}/{y} with edge caching,
 * and falls back to env.ASSETS.fetch(request) for / and /index.html.
 */

const RADAR_UPSTREAM =
  'https://gpsgadget.buienradar.nl/data/raintext/?lat=52.30038&lon=7.13223';
const METNO_UPSTREAM =
  'https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=52.30038&lon=7.13223';

const ALLOWED_STATIC_PATHS = new Set(['/', '/index.html']);

async function proxyWithCache(request, upstreamUrl, options, ctx) {
  const { edgeTtlSec, browserMaxAgeSec, userAgent, contentTypeFallback } = options;
  const cache = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const cacheKey = new Request(request.url, { method: 'GET' });

  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
  }

  const upstreamResp = await fetch(upstreamUrl, {
    headers: {
      'User-Agent': userAgent || 'BadBentheimVuurwerkweer/7.0',
    },
    cf: {
      cacheEverything: true,
      cacheTtl: edgeTtlSec,
    },
  });

  if (!upstreamResp.ok) {
    return new Response(`Upstream error ${upstreamResp.status}`, {
      status: upstreamResp.status >= 500 ? 502 : upstreamResp.status,
      headers: {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  const headers = new Headers();
  headers.set(
    'Content-Type',
    upstreamResp.headers.get('Content-Type') || contentTypeFallback || 'application/octet-stream'
  );
  headers.set('Cache-Control', `public, max-age=${browserMaxAgeSec}, s-maxage=${edgeTtlSec}`);
  headers.set('X-Content-Type-Options', 'nosniff');

  const response = new Response(upstreamResp.body, {
    status: 200,
    headers,
  });

  if (cache && ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
}

export default {
  async fetch(request, env, ctx) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === '/api/radar') {
      return proxyWithCache(
        request,
        RADAR_UPSTREAM,
        {
          edgeTtlSec: 90,
          browserMaxAgeSec: 60,
          userAgent: 'BadBentheimVuurwerkweer/7.0',
          contentTypeFallback: 'text/plain; charset=utf-8',
        },
        ctx
      );
    }

    if (pathname === '/api/metno') {
      return proxyWithCache(
        request,
        METNO_UPSTREAM,
        {
          edgeTtlSec: 720,
          browserMaxAgeSec: 300,
          userAgent: 'BadBentheimVuurwerkweer/7.0 (+https://landal.nl)',
          contentTypeFallback: 'application/json; charset=utf-8',
        },
        ctx
      );
    }

    const tileMatch = pathname.match(/^\/api\/tiles\/(\d+)\/(\d+)\/(\d+)$/);
    if (tileMatch) {
      const z = Number(tileMatch[1]);
      const x = Number(tileMatch[2]);
      const y = Number(tileMatch[3]);
      const maxIndex = Math.pow(2, z) - 1;
      if (!Number.isInteger(z) || z < 6 || z > 12 || x < 0 || y < 0 || x > maxIndex || y > maxIndex) {
        return new Response('Invalid tile coordinates', { status: 400 });
      }
      // Esri MapServer uses tile/{z}/{y}/{x} ordering (matching nginx.conf)
      const esriUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
      return proxyWithCache(
        request,
        esriUrl,
        {
          edgeTtlSec: 86400,
          browserMaxAgeSec: 86400,
          userAgent: 'BadBentheimVuurwerkweer/7.0',
          contentTypeFallback: 'image/jpeg',
        },
        ctx
      );
    }

    if (!ALLOWED_STATIC_PATHS.has(pathname)) {
      return new Response('Not Found', {
        status: 404,
        headers: { 'X-Content-Type-Options': 'nosniff' },
      });
    }

    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      const assetResp = await env.ASSETS.fetch(request);
      const headers = new Headers(assetResp.headers);
      headers.set('Cache-Control', 'no-cache, must-revalidate');
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('X-Frame-Options', 'SAMEORIGIN');
      headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
      return new Response(assetResp.body, {
        status: assetResp.status,
        statusText: assetResp.statusText,
        headers,
      });
    }

    return new Response('ASSETS binding missing', { status: 500 });
  },
};
