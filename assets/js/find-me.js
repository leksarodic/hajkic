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
    nearestTrail: null,
    miniMap: null,
    miniMapReady: false,
    miniTileError: false,
    miniUser: null,
    miniAccuracy: null,
    miniTrails: null,
    miniPois: null,
    miniSelected: null,
    miniSelectedLine: null,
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
    copyGss: $('#find-copy-gss'),
    clearTop: $('#find-poi-clear-top'),
    mapOpen: $('#find-map-open'),
    detail: $('#find-poi-detail'),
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
    el.copyGss?.addEventListener('click', copyGssMessage);
    $('#find-poi-clear')?.addEventListener('click', () => clearPoiSelection());
    el.clearTop?.addEventListener('click', () => clearPoiSelection());
    el.detail?.addEventListener('click', (event) => {
        if (event.target.closest('[data-poi-clear]')) clearPoiSelection();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && state.selectedPoiIndex !== null) clearPoiSelection();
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
    state.nearestTrail = {
        name: trail?.name || best.name || best.slug,
        slug: best.slug,
        mountain: trail?.mountain || null,
        region: trail?.region || null,
        distance: best.distance,
        bearing,
    };
    const start = trail?.start_point;
    const startDistance = Array.isArray(start) ? haversine(latitude, longitude, start[1], start[0]) : null;

    if (el.mapOpen) {
        el.mapOpen.href = mapUrl(best.slug);
        el.mapOpen.hidden = false;
    }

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
    if (state.selectedPoiIndex === index) {
        clearPoiSelection();
        return;
    }
    state.selectedPoiIndex = index;
    const item = state.nearbyPois[index];
    document.querySelectorAll('#find-pois [data-poi-index]').forEach((button) => {
        button.classList.toggle('is-selected', Number(button.dataset.poiIndex) === index);
    });
    renderPoiDetail(item);
    drawMiniMap();
    if (state.miniMap && state.position) {
        const { latitude, longitude } = state.position.coords;
        const bounds = L.latLngBounds([[latitude, longitude], [item.lat, item.lng]]).pad(0.25);
        state.miniMap.fitBounds(bounds, { padding: [22, 22], maxZoom: 14 });
    }
    document.querySelector('.find-card--map')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

function clearPoiSelection() {
    state.selectedPoiIndex = null;
    if (el.map) el.map.dataset.selected = '';
    if (el.detail) el.detail.hidden = true;
    if (el.detail) el.detail.innerHTML = '';
    if (el.clearTop) el.clearTop.hidden = true;
    const reset = $('#find-poi-clear');
    if (reset) reset.hidden = true;
    document.querySelectorAll('#find-pois [data-poi-index]').forEach((button) => button.classList.remove('is-selected'));
    drawMiniMap();
    if (state.miniMap && state.position) {
        state.miniMap.setView([state.position.coords.latitude, state.position.coords.longitude], 13);
    }
}

function renderPoiDetail(item) {
    const detail = $('#find-poi-detail');
    const reset = $('#find-poi-clear');
    if (!detail) return;
    const category = (state.poiIndex?.categories || []).find((entry) => entry.key === item.category);
    detail.innerHTML = `
        <div class="find-poi-detail__head">
            <div>
                <strong>${escapeHtml(item.name || category?.label || 'Toponim')}</strong>
                <span>${escapeHtml(category?.label || item.category)}</span>
            </div>
            <button type="button" class="find-poi-detail__close" data-poi-clear aria-label="Poništi izbor">×</button>
        </div>
        <p>${formatCoordinate(item.lat)}, ${formatCoordinate(item.lng)}</p>
        <p>${escapeHtml(formatShortDistance(item.distance) || '')} · ${Math.round(item.bearing)}° od vas${item.ele !== null && item.ele !== undefined ? ' · ' + formatNumber(item.ele, 0) + ' m' : ''}</p>
        ${item.osmUrl ? `<a href="${escapeHtml(item.osmUrl)}" target="_blank" rel="noopener">Prikaži na OpenStreetMap</a>` : ''}
    `;
    detail.hidden = false;
    if (reset) reset.hidden = false;
    if (el.clearTop) el.clearTop.hidden = false;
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

function initMiniMap() {
    if (state.miniMap || !el.map) return false;
    if (typeof L === 'undefined') {
        el.map.innerHTML = '<p class="find-empty">Karta nije dostupna u ovom pregledaču.</p>';
        return false;
    }
    el.map.innerHTML = '';
    state.miniMap = L.map(el.map, {
        zoomControl: true,
        attributionControl: true,
        scrollWheelZoom: false,
        preferCanvas: false,
    });
    state.miniMap.zoomControl.setPosition('topright');
    state.miniMap.on('click', () => {
        if (state.selectedPoiIndex !== null) clearPoiSelection();
    });
    const providers = window.HAJKIC?.map?.providers || [];
    const provider = providers.find((item) => item.id === 'topo') || providers[0];
    if (provider) {
        const tiles = L.tileLayer(provider.url, {
            attribution: provider.attribution,
            maxZoom: provider.max_zoom || 17,
            subdomains: provider.subdomains || 'abc',
        }).addTo(state.miniMap);
        tiles.on('tileerror', () => {
            state.miniTileError = true;
            const note = $('#find-map-note');
            if (note) note.hidden = false;
        });
        tiles.on('tileload', () => {
            state.miniTileError = false;
            const note = $('#find-map-note');
            if (note && navigator.onLine) note.hidden = true;
        });
    }
    L.control.scale({ position: 'bottomleft', imperial: false, maxWidth: 80 }).addTo(state.miniMap);
    state.miniMap.setView([44.0, 20.8], 7);
    window.setTimeout(() => state.miniMap?.invalidateSize({ pan: false }), 50);
    return true;
}

function drawMiniMap() {
    if (!el.map || !state.position) return;
    if (!initMiniMap() || !state.miniMap) return;
    const { latitude, longitude } = state.position.coords;

    if (!state.miniMapReady) {
        state.miniMap.setView([latitude, longitude], 13);
        state.miniMapReady = true;
    }

    // User position and accuracy.
    if (!state.miniUser) {
        state.miniUser = L.circleMarker([latitude, longitude], {
            radius: 8, color: '#fff', weight: 3, fillColor: '#cf5c28', fillOpacity: 1,
        }).addTo(state.miniMap);
    } else {
        state.miniUser.setLatLng([latitude, longitude]);
    }
    if (!state.miniAccuracy) {
        state.miniAccuracy = L.circle([latitude, longitude], {
            radius: 40, color: '#cf5c28', weight: 1, opacity: 0.3, fillColor: '#cf5c28', fillOpacity: 0.08,
            interactive: false,
        }).addTo(state.miniMap);
    } else {
        state.miniAccuracy.setLatLng([latitude, longitude]);
        state.miniAccuracy.setRadius(state.position.coords.accuracy || 40);
    }

    // Local trail geometry.
    if (!state.miniTrails) state.miniTrails = L.layerGroup().addTo(state.miniMap);
    state.miniTrails.clearLayers();
    const local = (lat, lng, span = 0.045) => Math.abs(lat - latitude) <= span && Math.abs(lng - longitude) <= span;
    if (state.overview?.features?.length) {
        for (const feature of state.overview.features) {
            for (const line of feature.geometry?.coordinates || []) {
                const coordinates = line.filter((coord) => local(coord[1], coord[0]));
                if (coordinates.length >= 2) {
                    L.polyline(coordinates.map(([lng, lat]) => [lat, lng]), {
                        color: '#286a48', weight: 2.5, opacity: 0.65, interactive: false,
                    }).addTo(state.miniTrails);
                }
            }
        }
    }

    // Nearby toponyms.
    if (!state.miniPois) state.miniPois = L.layerGroup().addTo(state.miniMap);
    state.miniPois.clearLayers();
    const categories = new Map((state.poiIndex?.categories || []).map((item) => [item.key, item]));
    state.nearbyPois.forEach((item, index) => {
        const color = categories.get(item.category)?.color || '#526050';
        const marker = L.circleMarker([item.lat, item.lng], {
            radius: 5.5, color: '#fff', weight: 1.5, fillColor: color, fillOpacity: 1,
            bubblingMouseEvents: false,
        }).addTo(state.miniPois);
        marker.bindTooltip(escapeHtml(item.name || categories.get(item.category)?.label || 'Toponim'), {
            className: 'hajkic-tooltip', direction: 'top', offset: [0, -6], opacity: 1,
        });
        marker.on('click', () => selectPoi(index));
    });

    // Selected toponym line and target.
    if (state.miniSelected) state.miniSelected.remove();
    if (state.miniSelectedLine) state.miniSelectedLine.remove();
    state.miniSelected = null;
    state.miniSelectedLine = null;
    const selected = state.selectedPoiIndex !== null ? state.nearbyPois[state.selectedPoiIndex] : null;
    if (selected) {
        state.miniSelectedLine = L.polyline([[latitude, longitude], [selected.lat, selected.lng]], {
            color: '#cf5c28', weight: 1.5, opacity: 0.8, dashArray: '5 5', interactive: false,
        }).addTo(state.miniMap);
        state.miniSelected = L.circleMarker([selected.lat, selected.lng], {
            radius: 9, color: '#cf5c28', weight: 2.5, fillColor: '#cf5c28', fillOpacity: 0.85,
        }).addTo(state.miniMap);
    }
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
    if (!state.position) {
        setStatus('Prvo uključite lokaciju.', true);
        return;
    }
    const c = state.position.coords;
    const text = `${formatCoordinate(c.latitude)}, ${formatCoordinate(c.longitude)}`;
    const copied = await copyText(text);
    setStatus(copied ? 'Koordinate su kopirane.' : 'Kopiranje nije uspelo.', !copied);
}

async function copyGssMessage() {
    if (!state.position) {
        setStatus('Prvo uključite lokaciju da biste napravili poruku za GSS.', true);
        return;
    }
    const c = state.position.coords;
    const trail = state.nearestTrail;
    const poi = state.nearbyPois[0];
    const lines = [
        'HITNO — molim GSS / 112',
        '',
        `Lokacija: ${formatCoordinate(c.latitude)}, ${formatCoordinate(c.longitude)}`,
        `DMS: ${toDms(c.latitude, 'N', 'S')} ${toDms(c.longitude, 'E', 'W')}`,
        `Tačnost GPS-a: ${formatShortDistance(c.accuracy) || 'nije dostupna'}`,
        c.altitude !== null && Number.isFinite(c.altitude) ? `Nadmorska visina: ${formatNumber(c.altitude, 0)} m` : 'Nadmorska visina: nije dostupna',
        c.speed !== null && Number.isFinite(c.speed) ? `Brzina: ${formatNumber(c.speed * 3.6, 1)} km/h` : null,
        c.heading !== null && Number.isFinite(c.heading) ? `Pravac: ${Math.round(c.heading)}°` : null,
        trail ? `Najbliža staza: ${trail.name} (${formatShortDistance(trail.distance)} od rute)` : null,
        trail?.mountain || trail?.region ? `Planina / region: ${[trail.mountain, trail.region].filter(Boolean).join(' · ')}` : null,
        poi ? `Najbliži toponim: ${poi.name || 'toponim'} (${formatShortDistance(poi.distance)}, ${Math.round(poi.bearing)}°)` : null,
        `Vreme: ${new Date().toLocaleString('sr-Latn-RS')}`,
        '',
        `Google Maps: https://www.google.com/maps?q=${c.latitude},${c.longitude}`,
        `OpenStreetMap: https://www.openstreetmap.org/?mlat=${c.latitude}&mlon=${c.longitude}#map=15/${c.latitude}/${c.longitude}`,
        '',
        'GSS: 062 46 46 46 · Hitno: 112',
    ].filter((line) => line !== null && line !== undefined);
    const copied = await copyText(lines.join('\n'));
    setStatus(copied ? 'Poruka za GSS je kopirana. Pošaljite je GSS-u ili pozovite 112.' : 'Kopiranje poruke nije uspelo.', !copied);
}

function toDms(value, positive, negative) {
    const direction = value >= 0 ? positive : negative;
    const absolute = Math.abs(value);
    const degrees = Math.floor(absolute);
    const minutesFloat = (absolute - degrees) * 60;
    const minutes = Math.floor(minutesFloat);
    const seconds = ((minutesFloat - minutes) * 60).toFixed(1);
    return `${degrees}°${String(minutes).padStart(2, '0')}'${seconds}"${direction}`;
}

async function copyText(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        try {
            const area = document.createElement('textarea');
            area.value = text;
            area.style.position = 'fixed';
            area.style.opacity = '0';
            document.body.appendChild(area);
            area.select();
            const ok = document.execCommand('copy');
            area.remove();
            return ok;
        } catch {
            return false;
        }
    }
}

function setStatus(message, isError = false) {
    if (!el.status) return;
    el.status.textContent = message;
    el.status.classList.toggle('is-error', isError);
}

function updateOnlineState() {
    if (el.offlineState) {
        el.offlineState.textContent = navigator.onLine ? 'Mreža je dostupna.' : 'Nema mreže — koristi se lokalna kopija.';
        el.offlineState.classList.toggle('is-offline', !navigator.onLine);
    }
    const note = $('#find-map-note');
    if (note) note.hidden = navigator.onLine;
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
