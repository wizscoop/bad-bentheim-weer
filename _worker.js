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

const ICON_180_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAYAAAA9zQYyAAADtElEQVR42u3dO47TUBSAYfeu2AEFi2CN7AmxJUokJEAUIIoZi0x8zz2Pr/jLOLL9TSZy7uM4373/KXXpcBEEtAS0BLQEtICWgJaAloCWgBbQEtAS0BLQEtACWgJaAloCWgJaQEtAS0BLQEtAX/X9y4e/uR5At8EMNdDtMEMNNNACGmgBDbSABhpooCEBGmgBDbSABlpAAw1097EVu0D7wxkEOhJYNGj/DYaBvgK24sZneS+oh4K++8ZneB+gh4O+8+bvfg+gB3+HXgFg5/FhBvp2CLuODfTgx3YrMew4LsxDf1iJQBF9TJiH/1K4Gkfk8WAGejmSqGPBDHQIlojjwAx0GJrVx4AZ6FA8K18PM9DhiFa9Fmagt6Be8TqYgd6G+u7XwAz09rESqz6dIQM6BWqYgR4zjhpmoFvNdoEZ6HbzEWEGOu2s8R9fP72aWdtAl+kK8iOwBXQpzFAD3Q4z1EC3www10ECrL+hHxj882yrMV6h3n58CQUfe7Ndu+krQGc5PQaB33OyXbvoq0FnOT0ADDTTQQPsO7Ts0zJ5yeMoBs+fQnkMDDTTQQBvLIaCNthPQxkMLaDNWgDancNCcwo+fvwFt1nefWd9AW5ejzbocvzH/CWgrJ5X/NQ9oa9u1Qf0v5o6orT46bPVRoJtjPgetD/0S5m6oreA/aAV/oAdgPofssXKFuRNqu2AN2QUL6CGYzwH7FP4P5i6o7SQ7YCdZoAdhPpvv9f0I5g6oj+mYV4DOhBroYZhXgc6A+i2Yq6M+pmNeCXo3aqCbjc/IAHrXuI9nMFdGfUzHHAF6xzkBPXBccyToyPO6A3NV1CVBR75fxXMDeui8wB2gV5/bnZgroi7z2G7Xf4Rq5we0qe9tFkVcgbkaaqCBBhroWZgroQa6AegIzFVQAw000EDPxFwBNdCFQe/AnB010EVB78ScGTXQBUFnwJwVNdDFQGfCnBE10G9c2w7mnKiB3jB2pBvmTKiB9ksg0II5K2qggQZaMGdFDTTQQAvmrKiBBhpowZwVNdBAAy2ggRbQQAMNNNBAAy2ggRbM6VADDbVPaAENtIAGGmiggQYaaAENtIAGWsZDAw000EBDbU6hgAZaUFuXQ0ADDTXMQAMNtKC2PrTGos50fYCG2h4rgtouWGqFOus1ARpsWyNrHuwq1wBosFtABhrsVpCBhr3leQEtoCWgJaAloAW0BLQEtAS0BLSAloCWgJaAloAW0BLQEtAS0BLQAloCWgJaAloCWkBLQEtAS8/2C8KgAZUUAyIiAAAAAElFTkSuQmCC';

const MANIFEST_JSON = JSON.stringify(
  {
    name: 'Bad Bentheim Vuurwerkweer',
    short_name: 'Bad Bentheim',
    description: 'Regen, windstoten, Vuurwerk Score en satellietkaart voor Landal Bad Bentheim (31 dec 14:00 - 02:00).',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#0b1120',
    theme_color: '#0b1120',
    lang: 'nl',
    icons: [
      {
        src: '/icon-180.png',
        sizes: '180x180',
        type: 'image/png',
        purpose: 'any',
      },
    ],
  },
  null,
  2
);

// Strictly network-first Service Worker with offline cache fallback (never cache-first for index.html or /api/*)
const SERVICE_WORKER_JS = `const CACHE_NAME = 'bad-bentheim-pwa-v7-1';
const WARM_URLS = ['/', '/manifest.webmanifest', '/icon-180.png'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.allSettled(
        WARM_URLS.map((u) =>
          fetch(u, { cache: 'reload' })
            .then((res) => (res && res.ok ? cache.put(u, res) : null))
            .catch(() => null)
        )
      )
    )
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js') return;

  // Strictly network-first: always load fresh deploys & live API data when online;
  // only fall back to cache when offline or network fails.
  event.respondWith(
    fetch(req)
      .then((response) => {
        if (response && response.ok) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return response;
      })
      .catch(async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(req);
        if (cached) return cached;
        if (req.mode === 'navigate' || url.pathname === '/' || url.pathname === '/index.html') {
          const fallback = (await cache.match('/')) || (await cache.match('/index.html'));
          if (fallback) return fallback;
        }
        return new Response('Offline', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      })
  );
});
`;

function decodeBase64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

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

    if (pathname === '/manifest.webmanifest') {
      return new Response(MANIFEST_JSON, {
        status: 200,
        headers: {
          'Content-Type': 'application/manifest+json; charset=utf-8',
          'Cache-Control': 'public, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    if (pathname === '/icon-180.png') {
      return new Response(decodeBase64ToBytes(ICON_180_PNG_BASE64), {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': 'public, max-age=86400',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

    if (pathname === '/sw.js') {
      return new Response(SERVICE_WORKER_JS, {
        status: 200,
        headers: {
          'Content-Type': 'application/javascript; charset=utf-8',
          'Cache-Control': 'no-cache, no-store, must-revalidate',
          'Service-Worker-Allowed': '/',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    }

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
