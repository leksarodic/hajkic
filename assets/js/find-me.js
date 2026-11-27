import {
    bearingDegrees,
    escapeHtml,
    formatNumber,
    formatShortDistance,
    haversine,
} from './lib/format.js';
import { dataUrl, loadIndex, loadOverview, loadPoiIndex, loadPois } from './lib/store.js';

const $ = (selector) => document.querySelector(selector);
const state = {
    index: null,
    overview: null,
    poiIndex: null,
    pois: null,
    position: null,
    watchId: null,
    heading: null,
    compassBound: false,
    cached: false,
};

const el = {
    lat: $('#find-lat'),
    lon: $('#find-lon'),
    accuracy: $('#find-accuracy'),
    altitude: $('#find-altitude'),
    speed: $('#find-speed'),
    heading: $('#find-heading'),
    time: $('#find-time'),
    localTime: $('#find-local-time'),
    status: $('#find-status'),
    nearest: $('#find-nearest'),
    pois: $('#find-pois'),
    map: $('#find-map'),
    dot: $('#find-dot'),
    needle: $('#find-needle'),
    compassValue: $('#find-compass-value'),
    compassNote: $('#find-compass-note'),
    compassButton: $('#find-compass-button'),
    offlineState: $('#find-offline-state'),
    cacheCount: $('#find-cache-count'),
    copy: $('#find-copy'),
};

boot().catch((error) => {
    console.error(error);
    setStatus('Podaci trenutno nisu dostupni. Proverite vezu ili osvežite stranicu.', true);
});

async function boot() {
    bindActions();
    updateOnlineState();
    window.addEventListener('online', updateOnlineState);
    window.addEventListener('offline', updateOnlineState);

    const [index, overview, poiIndex, pois] = await Promise.all([
        loadIndex().catch(() => null),
        loadOverview().catch(() => null),
        loadPoiIndex().catch(() => null),
        loadPois().catch(() => null),
    ]);
    state.index = index;
    state.overview = overview;
    state.poiIndex = poiIndex;
    state.pois = pois;

    initCompass();
    await maybeStartFromPermission();
    cacheForOffline();
}

function bindActions() {
    $('#find-start')?.addEventListener('click', startLocation);
    $('#find-offline')?.addEventListener('click', () => cacheForOffline(true));
    $('#find-cache-now')?.addEventListener('click', () => cacheForOffline(true));
    el.compassButton?.addEventListener('click', requestCompass);
    el.copy?.addEventListener('click', copyCoordinates);

    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission !== 'function') {
        bindCompass();
    }
}

async function maybeStartFromPermission() {
    // Safari/iOS may show the permission dialog immediately, but some versions
    // require a user gesture. Try once, then retry on the first tap.
    let permissionState = 'prompt';
    try {
        if (navigator.permissions?.query) {
            const permission = await navigator.permissions.query({ name: 'geolocation' });
            permissionState = permission.state;
        }
    } catch {
        // Safari often does not expose geolocation permission state.
    }

    if (permissionState === 'denied') {
        setStatus('Lokacija je blokirana. U Safariju otvorite aA → Postavke veb-sajta → Lokacija i izaberite Dozvoli.', true);
        return;
    }

    window.setTimeout(startLocation, 250);
    document.addEventListener('pointerdown', function retryLocation() {
        document.removeEventListener('pointerdown', retryLocation);
        if (state.watchId === null) startLocation();
    }, { once: true });
}

function startLocation() {
    if (!navigator.geolocation) {
        setStatus('Ovaj pregledač ne podržava GPS lokaciju.', true);
        return;
    }
    if (state.watchId !== null) return;

    const startButton = $('#find-start');
    if (startButton) {
        startButton.textContent = 'Lokacija uključena';
        startButton.classList.add('is-active');
    }
    setStatus('Tražim GPS signal… Dozvolite lokaciju ako se pojavi dijalog.');
    el.dot?.classList.add('is-live');
    state.watchId = navigator.geolocation.watchPosition(
        updatePosition,
        (error) => {
            if (error.code === 1) {
                const startButton = $('#find-start');
                if (startButton) {
                    startButton.textContent = 'Dozvoli lokaciju';
                    startButton.classList.remove('is-active');
                }
            }
            const message = error.code === 1
                ? 'Pristup lokaciji je odbijen. U Safariju: aA → Postavke veb-sajta → Lokacija → Dozvoli.'
                : error.code === 3
                    ? 'GPS signal je istekao. Izađite na otvoreno i pokušajte ponovo.'
                    : 'Lokacija trenutno nije dostupna.';
            setStatus(message, true);
        },
        { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 }
    );
}

function updatePosition(position) {
    state.position = position;
    const c = position.coords;
    setStatus(`Lokacija primljena · tačnost ${formatShortDistance(c.accuracy) || '—'}`);

    if (el.lat) el.lat.textContent = formatCoordinate(c.latitude);
    if (el.lon) el.lon.textContent = formatCoordinate(c.longitude);
    if (el.accuracy) el.accuracy.textContent = formatShortDistance(c.accuracy) || 'nije dostupno';
    if (el.altitude) {
        el.altitude.textContent = c.altitude !== null && Number.isFinite(c.altitude)
            ? `${formatNumber(c.altitude, 0)} m${c.altitudeAccuracy ? ` (±${formatNumber(c.altitudeAccuracy, 0)} m)` : ''}`
            : 'nije dostupno';
    }
    if (el.speed) {
        el.speed.textContent = c.speed !== null && Number.isFinite(c.speed)
            ? `${formatNumber(c.speed * 3.6, 1)} km/h`
            : 'nije dostupno';
    }
    if (el.heading) {
        const heading = state.heading ?? c.heading;
        el.heading.textContent = heading !== null && Number.isFinite(heading) ? `${Math.round(heading)}°` : 'nije dostupno';
    }
    if (el.time) el.time.textContent = new Date(position.timestamp).toLocaleString('sr-Latn-RS');
    if (el.localTime) {
        el.localTime.textContent = new Intl.DateTimeFormat('sr-Latn-RS', {
            dateStyle: 'medium',
            timeStyle: 'medium',
            timeZone: 'Europe/Belgrade',
        }).format(new Date());
    }

    updateNearestTrail();
    updateNearbyPois();
    drawMiniMap();
    updateCompass();
}

function formatCoordinate(value) {
    return Number(value).toFixed(6).replace('.', ',');
}

function updateNearestTrail() {
    if (!el.nearest || !state.position) return;
    const { latitude, longitude } = state.position.coords;
    const overview = state.overview;
    const index = state.index;
    if (!overview?.features?.length || !index?.trails?.length) {
        el.nearest.innerHTML = '<p class="find-empty">Lokalna geometrija staza nije dostupna.</p>';
        return;
    }

    let best = null;
    for (const feature of overview.features) {
        const geometry = feature.geometry;
        if (!geometry || geometry.type !== 'MultiLineString') continue;
        for (const line of geometry.coordinates || []) {
            for (let i = 1; i < line.length; i++) {
                const result = pointToSegment(latitude, longitude, line[i - 1], line[i]);
                if (!best || result.distance < best.distance) {
                    best = {
                        distance: result.distance,
                        lat: result.lat,
                        lng: result.lng,
                        slug: feature.properties?.slug,
                        name: feature.properties?.name,
                    };
                }
            }
        }
    }

    if (!best || !best.slug) {
        el.nearest.innerHTML = '<p class="find-empty">Nema staze u lokalnom katalogu.</p>';
        return;
    }

    const trail = index.trails.find((item) => item.slug === best.slug);
    const bearing = bearingDegrees(latitude, longitude, best.lat, best.lng);
    const start = trail?.start_point;
    const startDistance = Array.isArray(start) ? haversine(latitude, longitude, start[1], start[0]) : null;

    el.nearest.innerHTML = `
        <div class="find-nearest__title">${escapeHtml(trail?.name || best.name || best.slug)}</div>
        <p class="find-nearest__meta">${escapeHtml(trail?.mountain || '')}${trail?.region ? ' · ' + escapeHtml(trail.region) : ''}</p>
        <dl class="find-facts">
            <div><dt>Najbliža točka rute</dt><dd>${escapeHtml(formatShortDistance(best.distance) || '—')} · ${Math.round(bearing)}°</dd></div>
            ${startDistance !== null ? `<div><dt>Do početka staze</dt><dd>${escapeHtml(formatShortDistance(startDistance) || '—')} · ${Math.round(bearingDegrees(latitude, longitude, start[1], start[0]))}°</dd></div>` : ''}
            <div><dt>Težina</dt><dd>${escapeHtml(trail?.difficulty_label || 'nije dostupno')}</dd></div>
            <div><dt>GPX</dt><dd>${trail?.gpx?.available ? 'dostupan' : 'nije dostupan'}</dd></div>
        </dl>
        <div class="find-nearest__actions">
            <a class="btn btn--primary btn--small" href="${escapeHtml(mapUrl(best.slug))}">Otvori na mapi</a>
            <a class="btn btn--ghost btn--small" href="${escapeHtml(trailUrl(best.slug))}">Detalji staze</a>
        </div>
    `;
}

function updateNearbyPois() {
    if (!el.pois || !state.position) return;
    const pois = state.pois?.features;
    if (!pois?.length) {
        el.pois.innerHTML = '<li class="find-empty">Toponimi još nisu učitani.</li>';
        return;
    }
    const { latitude, longitude } = state.position.coords;
    const labels = new Map((state.poiIndex?.categories || []).map((item) => [item.key, item]));
    const nearby = [];
    for (const feature of pois) {
        const [lng, lat] = feature.geometry?.coordinates || [];
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        const distance = haversine(latitude, longitude, lat, lng);
        if (distance > 5000) continue;
        nearby.push({
            name: feature.properties?.name,
            category: feature.properties?.category,
            ele: feature.properties?.ele,
            distance,
            bearing: bearingDegrees(latitude, longitude, lat, lng),
            osmUrl: feature.properties?.osm_url,
        });
    }
    nearby.sort((a, b) => a.distance - b.distance);

    if (!nearby.length) {
        el.pois.innerHTML = '<li class="find-empty">Nema toponima u krugu od 5 km.</li>';
        return;
    }

    el.pois.innerHTML = nearby.slice(0, 8).map((item) => {
        const category = labels.get(item.category);
        return `<li>
            <span class="find-poi-dot" style="background:${escapeHtml(category?.color || '#526050')}"></span>
            <span class="find-poi-body">
                <strong>${escapeHtml(item.name || category?.label || 'Toponim')}</strong>
                <small>${escapeHtml(category?.label || item.category)}${item.ele !== null && item.ele !== undefined ? ' · ' + formatNumber(item.ele, 0) + ' m' : ''}</small>
            </span>
            <span class="find-poi-distance">${escapeHtml(formatShortDistance(item.distance) || '')} · ${Math.round(item.bearing)}°</span>
        </li>`;
    }).join('');
}

function pointToSegment(lat, lng, a, b) {
    const lat0 = ((a[1] + b[1]) / 2) * Math.PI / 180;
    const mx = 111320 * Math.cos(lat0);
    const my = 110574;
    const px = (lng - a[0]) * mx;
    const py = (lat - a[1]) * my;
    const bx = (b[0] - a[0]) * mx;
    const by = (b[1] - a[1]) * my;
    const denom = bx * bx + by * by;
    let t = denom === 0 ? 0 : (px * bx + py * by) / denom;
    t = Math.max(0, Math.min(1, t));
    const nearestLng = a[0] + t * (b[0] - a[0]);
    const nearestLat = a[1] + t * (b[1] - a[1]);
    return {
        distance: haversine(lat, lng, nearestLat, nearestLng),
        lat: nearestLat,
        lng: nearestLng,
    };
}

function drawMiniMap() {
    if (!el.map || !state.position) return;
    const { latitude, longitude } = state.position.coords;
    const span = 0.055; // roughly 6 km in each direction
    const width = 420;
    const height = 300;
    const project = (lat, lng) => ({
        x: 20 + ((lng - (longitude - span)) / (span * 2)) * (width - 40),
        y: 20 + (((latitude + span) - lat) / (span * 2)) * (height - 40),
    });

    const parts = [];
    if (state.overview?.features?.length) {
        for (const feature of state.overview.features) {
            const lines = feature.geometry?.coordinates || [];
            for (const line of lines) {
                const path = line.map((coord, index) => {
                    const p = project(coord[1], coord[0]);
                    return `${index === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`;
                }).join(' ');
                if (path) parts.push(`<path class="find-map__trail" d="${path}"/>`);
            }
        }
    }
    if (state.pois?.features?.length) {
        const categories = new Map((state.poiIndex?.categories || []).map((item) => [item.key, item]));
        for (const feature of state.pois.features) {
            const [lng, lat] = feature.geometry?.coordinates || [];
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
            if (Math.abs(lat - latitude) > span || Math.abs(lng - longitude) > span) continue;
            const p = project(lat, lng);
            const color = categories.get(feature.properties?.category)?.color || '#526050';
            parts.push(`<circle class="find-map__poi" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.5" fill="${escapeHtml(color)}"/>`);
        }
    }

    const p = project(latitude, longitude);
    el.map.innerHTML = `
        <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Šematska karta okoline bez mrežne podloge">
            <rect width="${width}" height="${height}" fill="transparent"/>
            ${parts.join('')}
            <circle class="find-map__user-ring" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="13"/>
            <circle class="find-map__user" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="5.5"/>
            <line class="find-map__north" x1="${width - 34}" y1="38" x2="${width - 34}" y2="14"/>
            <text class="find-map__north-label" x="${width - 34}" y="11" text-anchor="middle">S</text>
            <text class="find-map__scale" x="20" y="${height - 10}">≈ 5 km</text>
        </svg>
    `;
}

function updateCompass() {
    if (!el.needle) return;
    if (state.heading === null) {
        el.needle.style.transform = 'rotate(0deg)';
        if (el.compassValue) el.compassValue.textContent = state.compassMessage || 'Dodirnite „Uključi kompas“';
        return;
    }
    el.needle.style.transform = `rotate(${state.heading}deg)`;
    if (el.compassValue) el.compassValue.textContent = `${Math.round(state.heading)}°`;
    if (el.heading) el.heading.textContent = `${Math.round(state.heading)}°`;
}

function initCompass() {
    if (typeof DeviceOrientationEvent === 'undefined') {
        setCompassUnavailable('Kompas nije dostupan na ovom uređaju. Računari obično nemaju senzor; koristite telefon.');
        return;
    }
    const isTouchDevice = navigator.maxTouchPoints > 0 || (typeof window.ontouchstart !== 'undefined' && window.matchMedia('(pointer: coarse)').matches);
    if (!isTouchDevice) {
        setCompassUnavailable('Kompas nije dostupan na računaru. Na telefonu ga možete uključiti dodirom.');
        return;
    }
    if (el.compassValue) el.compassValue.textContent = 'Dodirnite „Uključi kompas“';
}

function setCompassUnavailable(message) {
    state.compassMessage = message;
    if (el.compassValue) el.compassValue.textContent = message;
    if (el.compassNote) el.compassNote.textContent = 'Kompas koristi senzore telefona. Na laptopu nije dostupan.';
    if (el.compassButton) el.compassButton.hidden = true;
}

function bindCompass() {
    if (state.compassBound) return;
    state.compassBound = true;
    const onOrientation = (event) => {
        if (typeof event.webkitCompassHeading === 'number') {
            state.heading = event.webkitCompassHeading;
        } else if (typeof event.alpha === 'number') {
            state.heading = (360 - event.alpha) % 360;
        }
        updateCompass();
    };
    window.addEventListener('deviceorientationabsolute', onOrientation, true);
    window.addEventListener('deviceorientation', onOrientation, true);
}

async function requestCompass() {
    try {
        if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
            const permission = await DeviceOrientationEvent.requestPermission();
            if (permission !== 'granted') {
                if (el.compassValue) el.compassValue.textContent = 'Pristup kompasu je odbijen';
                return;
            }
        }
        bindCompass();
        if (el.compassValue) el.compassValue.textContent = 'Kompas je uključen';
        if (el.compassNote) el.compassNote.textContent = 'Kompas se osvežava sa telefona.';
        el.compassButton.hidden = true;
        window.setTimeout(() => {
            if (state.heading === null) setCompassUnavailable('Kompas nije dostupan na ovom uređaju. Proverite dozvole za kretanje/senzore.');
        }, 3000);
    } catch {
        if (el.compassValue) el.compassValue.textContent = 'Kompas nije dostupan';
    }
}

async function copyCoordinates() {
    if (!state.position) return;
    const c = state.position.coords;
    const text = `${formatCoordinate(c.latitude)}, ${formatCoordinate(c.longitude)}`;
    try {
        await navigator.clipboard.writeText(text);
        setStatus('Koordinate su kopirane.');
    } catch {
        setStatus('Kopiranje nije uspelo.', true);
    }
}

function setStatus(message, isError = false) {
    if (!el.status) return;
    el.status.textContent = message;
    el.status.classList.toggle('is-error', isError);
}

function updateOnlineState() {
    if (!el.offlineState) return;
    el.offlineState.textContent = navigator.onLine ? 'Mreža je dostupna.' : 'Nema mreže — koristi se lokalna kopija.';
    el.offlineState.classList.toggle('is-offline', !navigator.onLine);
}

async function cacheForOffline(manual = false) {
    if (!('serviceWorker' in navigator)) {
        if (el.cacheCount) el.cacheCount.textContent = 'Offline keš zahteva HTTPS i podršku pregledača.';
        return;
    }
    if (!navigator.onLine && !manual) return;
    if (state.cached && !manual) return;

    try {
        const registration = await navigator.serviceWorker.ready;
        if (!registration.active) return;
        const urls = [
            dataUrl('data/trails-index.json'),
            dataUrl('data/overview.geojson'),
            dataUrl('data/pois/index.json'),
            dataUrl('data/pois/pois.geojson'),
            new URL('pronadji-me', registration.scope).href,
            new URL('pronadji-me/', registration.scope).href,
        ];
        registration.active.postMessage({ type: 'CACHE_URLS', urls });
        state.cached = true;
        if (el.cacheCount) el.cacheCount.textContent = 'Lokalna kopija se čuva…';
        if (manual) setStatus('Offline kopija se priprema…');
    } catch {
        if (el.cacheCount) el.cacheCount.textContent = 'Offline keš trenutno nije dostupan.';
    }
}

navigator.serviceWorker?.addEventListener('message', (event) => {
    if (event.data?.type === 'CACHE_DONE') {
        if (el.cacheCount) el.cacheCount.textContent = `Sačuvano za offline (${event.data.count} datoteka).`;
        if (el.offlineState) el.offlineState.textContent = navigator.onLine ? 'Mreža je dostupna · offline kopija spremna.' : 'Nema mreže — koristi se lokalna kopija.';
    }
});

function mapUrl(slug) {
    return `${window.HAJKIC?.base || '/'}?trail=${encodeURIComponent(slug)}`;
}

function trailUrl(slug) {
    return `${String(window.HAJKIC?.trailBase || '/staza/').replace(/\/?$/, '/')}${encodeURIComponent(slug)}`;
}
