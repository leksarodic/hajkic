/* Hajkić offline shell. Served from the application root. */
/* Bump VERSION whenever cached shell files change, so old JS/CSS is discarded. */
const VERSION = 'hajkic-v2';
const SCOPE = self.registration.scope;

const CORE = [
    '',
    'pronadji-me',
    'pronadji-me/',
    'assets/css/app.css',
    'assets/js/find-me.js',
    'assets/js/lib/format.js',
    'assets/js/lib/store.js',
    'assets/img/favicon.svg',
    'assets/img/contours.svg',
    'assets/vendor/leaflet.css',
    'assets/vendor/leaflet.js',
    'assets/vendor/MarkerCluster.css',
    'assets/vendor/MarkerCluster.Default.css',
    'assets/vendor/leaflet.markercluster.js',
    'assets/vendor/images/marker-icon.png',
    'assets/vendor/images/marker-icon-2x.png',
    'assets/vendor/images/marker-shadow.png',
    'assets/fonts/inter-tight-normal-300_700-latin.woff2',
    'assets/fonts/inter-tight-normal-300_700-latin-ext.woff2',
    'assets/fonts/instrument-serif-normal-400-latin.woff2',
    'assets/fonts/instrument-serif-normal-400-latin-ext.woff2',
    'assets/fonts/ibm-plex-mono-normal-400-latin.woff2',
    'assets/fonts/ibm-plex-mono-normal-500-latin.woff2',
];

self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        const cache = await caches.open(VERSION);
        await Promise.all(CORE.map(async (path) => {
            try {
                await cache.add(new Request(new URL(path, SCOPE), { cache: 'reload' }));
            } catch {
                // One missing optional asset must not break the install.
            }
        }));
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter((key) => key !== VERSION).map((key) => caches.delete(key)));
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.endsWith('/sw.js')) return;

    // Navigation: network first, then the exact page, then the offline finder.
    if (request.mode === 'navigate') {
        event.respondWith((async () => {
            try {
                const response = await fetch(request);
                if (response.ok) {
                    const cache = await caches.open(VERSION);
                    cache.put(request, response.clone());
                }
                return response;
            } catch {
                const cached = await caches.match(request, { ignoreSearch: false });
                if (cached) return cached;
                return (await caches.match(new URL('pronadji-me/', SCOPE)))
                    || (await caches.match(new URL('pronadji-me', SCOPE)))
                    || Response.error();
            }
        })());
        return;
    }

    // Local assets and data.
    if (url.pathname.includes('/data/') || url.pathname.includes('/assets/')) {
        const isCode = /\.(?:js|css)$/.test(url.pathname);
        event.respondWith((async () => {
            const cache = await caches.open(VERSION);

            // Scripts and styles: network first so a deployment is picked up on
            // the next load; cached copies still make the offline page work.
            if (isCode) {
                try {
                    const response = await fetch(request);
                    if (response.ok) cache.put(request, response.clone());
                    return response;
                } catch {
                    return (await cache.match(request)) || Response.error();
                }
            }

            // Data, fonts and images: fast cache, refreshed in the background.
            const cached = await cache.match(request);
            const network = fetch(request).then((response) => {
                if (response.ok) cache.put(request, response.clone());
                return response;
            }).catch(() => null);

            return cached || (await network) || Response.error();
        })());
    }
});

self.addEventListener('message', (event) => {
    if (event.data?.type !== 'CACHE_URLS' || !Array.isArray(event.data.urls)) return;
    const urls = event.data.urls;

    event.waitUntil((async () => {
        const cache = await caches.open(VERSION);
        let count = 0;
        await Promise.all(urls.map(async (url) => {
            try {
                const response = await fetch(url, { cache: 'reload' });
                if (response.ok) {
                    await cache.put(url, response);
                    count++;
                }
            } catch {
                // Keep the offline page partial rather than failing all.
            }
        }));
        const clients = await self.clients.matchAll({ includeUncontrolled: true });
        for (const client of clients) {
            client.postMessage({ type: 'CACHE_DONE', count });
        }
    })());
});
