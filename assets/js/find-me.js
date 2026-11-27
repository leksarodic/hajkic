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
    nearbyPois: [],
    selectedPoiIndex: null,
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
    $('#find-poi-clear')?.addEventListener('click', () => clearPoiSelection());
    el.map?.addEventListener('click', (event) => {
        const circle = event.target.closest('[data-poi-index]');
        if (circle) selectPoi(Number(circle.dataset.poiIndex));
    });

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
            lat,
            lng,
        });
    }
    nearby.sort((a, b) => a.distance - b.distance);
    state.nearbyPois = nearby.slice(0, 8);

    if (!nearby.length) {
        el.pois.innerHTML = '<li class="find-empty">Nema toponima u krugu od 5 km.</li>';
        return;
    }

    el.pois.innerHTML = state.nearbyPois.map((item, index) => {
        const category = labels.get(item.category);
        return `<li>
            <button type="button" class="find-poi-item ${index === state.selectedPoiIndex ? 'is-selected' : ''}" data-poi-index="${index}">
                <span class="find-poi-dot" style="background:${escapeHtml(category?.color || '#526050')}"></span>
                <span class="find-poi-body">
                    <strong>${escapeHtml(item.name || category?.label || 'Toponim')}</strong>
                    <small>${escapeHtml(category?.label || item.category)}${item.ele !== null && item.ele !== undefined ? ' · ' + formatNumber(item.ele, 0) + ' m' : ''}</small>
                </span>
                <span class="find-poi-distance">${escapeHtml(formatShortDistance(item.distance) || '')} · ${Math.round(item.bearing)}°</span>
            </button>
        </li>`;
    }).join('');

    el.pois.querySelectorAll('[data-poi-index]').forEach((button) => {
        button.addEventListener('click', () => selectPoi(Number(button.dataset.poiIndex)));
    });
}

function selectPoi(index) {
    if (!Number.isInteger(index) || !state.nearbyPois[index]) return;
    state.selectedPoiIndex = index;
    const item = state.nearbyPois[index];
    document.querySelectorAll('#find-pois [data-poi-index]').forEach((button) => {
        button.classList.toggle('is-selected', Number(button.dataset.poiIndex) === index);
    });
    renderPoiDetail(item);
    drawMiniMap();
    document.querySelector('.find-card--map')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function clearPoiSelection() {
    state.selectedPoiIndex = null;
    if (el.map) el.map.dataset.selected = '';
    const detail = $('#find-poi-detail');
    if (detail) detail.hidden = true;
    const reset = $('#find-poi-clear');
    if (reset) reset.hidden = true;
    document.querySelectorAll('#find-pois [data-poi-index]').forEach((button) => button.classList.remove('is-selected'));
    drawMiniMap();
}

function renderPoiDetail(item) {
    const detail = $('#find-poi-detail');
    const reset = $('#find-poi-clear');
    if (!detail) return;
    const category = (state.poiIndex?.categories || []).find((entry) => entry.key === item.category);
    detail.innerHTML = `
        <strong>${escapeHtml(item.name || category?.label || 'Toponim')}</strong>
        <span>${escapeHtml(category?.label || item.category)}</span>
        <p>${formatCoordinate(item.lat)}, ${formatCoordinate(item.lng)}</p>
        <p>${escapeHtml(formatShortDistance(item.distance) || '')} · ${Math.round(item.bearing)}° od vas${item.ele !== null && item.ele !== undefined ? ' · ' + formatNumber(item.ele, 0) + ' m' : ''}</p>
        ${item.osmUrl ? `<a href="${escapeHtml(item.osmUrl)}" target="_blank" rel="noopener">Prikaži na OpenStreetMap</a>` : ''}
    `;
    detail.hidden = false;
    if (reset) reset.hidden = false;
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
    const inLocal = (lat, lng, margin = 1.08) =>
        Math.abs(lat - latitude) <= span * margin && Math.abs(lng - longitude) <= span * margin;

    const parts = [];
    const grid = [];
    for (let i = 0; i <= 5; i++) {
        const x = 20 + (i / 5) * (width - 40);
        const y = 20 + (i / 5) * (height - 40);
        grid.push(`<line class="find-map__grid" x1="${x}" y1="20" x2="${x}" y2="${height - 20}"/>`);
        grid.push(`<line class="find-map__grid" x1="20" y1="${y}" x2="${width - 20}" y2="${y}"/>`);
    }

    if (state.overview?.features?.length) {
        for (const feature of state.overview.features) {
            const lines = feature.geometry?.coordinates || [];
            for (const line of lines) {
                let path = [];
                const flush = () => {
                    if (path.length >= 2) {
                        parts.push(`<path class="find-map__trail find-map__trail--other" d="${path.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}"/>`);
                    }
                    path = [];
                };
                for (const coordinate of line) {
                    if (!inLocal(coordinate[1], coordinate[0])) {
                        flush();
                        continue;
                    }
                    path.push(project(coordinate[1], coordinate[0]));
                }
                flush();
            }
        }
    }

    if (state.pois?.features?.length) {
        const categories = new Map((state.poiIndex?.categories || []).map((item) => [item.key, item]));
        for (const feature of state.pois.features) {
            const [lng, lat] = feature.geometry?.coordinates || [];
            if (!Number.isFinite(lat) || !Number.isFinite(lng) || !inLocal(lat, lng)) continue;
            const p = project(lat, lng);
            const color = categories.get(feature.properties?.category)?.color || '#526050';
            parts.push(`<circle class="find-map__poi" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.5" fill="${escapeHtml(color)}"/>`);
        }
    }

    const p = project(latitude, longitude);
    const selected = state.selectedPoiIndex !== null ? state.nearbyPois[state.selectedPoiIndex] : null;
    if (selected) {
        const target = project(selected.lat, selected.lng);
        parts.push(`<line class="find-map__target-line" x1="${p.x.toFixed(1)}" y1="${p.y.toFixed(1)}" x2="${target.x.toFixed(1)}" y2="${target.y.toFixed(1)}"/>`);
        parts.push(`<circle class="find-map__target" cx="${target.x.toFixed(1)}" cy="${target.y.toFixed(1)}" r="8"><title>${escapeHtml(selected.name || 'Toponim')}</title></circle>`);
    }

    el.map.innerHTML = `
        <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Šematska karta okoline sa lokalnim stazama, vašom pozicijom i toponimima">
            <rect width="${width}" height="${height}" fill="transparent"/>
            <g>${grid.join('')}</g>
            ${parts.join('')}
            <circle class="find-map__user-ring" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="13"/>
            <circle class="find-map__user" cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="5.5"/>
            <line class="find-map__north" x1="${width - 34}" y1="38" x2="${width - 34}" y2="14"/>
            <text class="find-map__north-label" x="${width - 34}" y="11" text-anchor="middle">S</text>
            <text class="find-map__scale" x="20" y="${height - 10}">≈ 5 km</text>
        </svg>
    `;

    // Clickable toponym dots on the schematic map. Only dots that are also in
    // the nearby list get an index, so the click can never select the wrong POI.
    el.map.querySelectorAll('.find-map__poi').forEach((circle) => {
        const cx = Number(circle.getAttribute('cx'));
        const cy = Number(circle.getAttribute('cy'));
        const match = state.nearbyPois.findIndex((item) => {
            const projected = project(item.lat, item.lng);
            return Math.abs(projected.x - cx) < 0.2 && Math.abs(projected.y - cy) < 0.2;
        });
        if (match >= 0) {
            circle.dataset.poiIndex = String(match);
            circle.setAttribute('role', 'button');
            circle.setAttribute('tabindex', '0');
        }
    });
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
    const base = window.HAJKIC?.mapBase;
    if (base) return `${String(base).replace(/\/?$/, '/')}${encodeURIComponent(slug)}`;
    return `${window.HAJKIC?.base || '/'}?trail=${encodeURIComponent(slug)}`;
}

function trailUrl(slug) {
    return `${String(window.HAJKIC?.trailBase || '/staza/').replace(/\/?$/, '/')}${encodeURIComponent(slug)}`;
}
