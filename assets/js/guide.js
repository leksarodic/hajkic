import { bearingDegrees, formatNumber, formatShortDistance, haversine } from './lib/format.js';
import { showToast } from './lib/dom.js';

/**
 * “Vodi me” guidance for the selected trail.
 *
 * It compares the GPS position with the actual GPX geometry, reports whether
 * the hiker is on / near / off the route, shows progress and points to the
 * nearest point on the route. It never invents a route.
 */
export class Guide {
    constructor(map, elements) {
        this.map = map;
        this.el = elements;
        this.watchId = null;
        this.active = false;
        this.route = null;
        this.trail = null;
        this.last = null;
        this.bind();
    }

    bind() {
        this.el.close?.addEventListener('click', () => this.close());
        this.el.stop?.addEventListener('click', () => this.stop());
        this.el.start?.addEventListener('click', () => {
            if (this.trail && this.route) {
                this.beginWatch();
            }
        });
    }

    setTrail(trail, geojson) {
        this.trail = trail;
        this.route = this.buildRoute(trail, geojson);
        if (this.el.name) this.el.name.textContent = trail.name || 'Staza';
        this.el.panel.hidden = false;
    }

    buildRoute(trail, geojson) {
        const segments = [];
        let total = 0;
        let previous = null;

        const features = (geojson?.features || []).filter((feature) =>
            feature.properties?.kind === 'trail' && feature.geometry?.type === 'LineString'
        ).sort((a, b) => {
            const track = (a.properties.track ?? 0) - (b.properties.track ?? 0);
            return track !== 0 ? track : (a.properties.segment ?? 0) - (b.properties.segment ?? 0);
        });

        for (const feature of features) {
            const points = [];
            let first = true;
            for (const [lng, lat] of feature.geometry.coordinates || []) {
                if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
                if (previous && !first) {
                    total += haversine(previous[0], previous[1], lat, lng);
                }
                points.push({ lat, lng, d: total });
                previous = [lat, lng];
                first = false;
            }
            if (points.length >= 2) segments.push(points);
        }

        const start = trail.geometry?.start_point;
        const startPoint = Array.isArray(start) && start.length >= 2
            ? { lat: start[1], lng: start[0] }
            : (segments[0]?.[0] || null);

        return {
            segments,
            total,
            start: startPoint,
            name: trail.name,
            slug: trail.slug,
        };
    }

    nearest(lat, lng) {
        if (!this.route) return null;
        let best = null;
        for (const segment of this.route.segments) {
            for (let i = 1; i < segment.length; i++) {
                const a = segment[i - 1];
                const b = segment[i];
                const nearest = this.pointToSegment(lat, lng, a, b);
                if (!best || nearest.distance < best.distance) {
                    best = {
                        distance: nearest.distance,
                        lat: nearest.lat,
                        lng: nearest.lng,
                        progress: a.d + nearest.t * (b.d - a.d),
                    };
                }
            }
        }
        if (!best && this.route.start) {
            best = {
                distance: haversine(lat, lng, this.route.start.lat, this.route.start.lng),
                lat: this.route.start.lat,
                lng: this.route.start.lng,
                progress: 0,
            };
        }
        return best;
    }

    pointToSegment(lat, lng, a, b) {
        const lat0 = ((a.lat + b.lat) / 2) * Math.PI / 180;
        const mx = 111320 * Math.cos(lat0);
        const my = 110574;
        const px = (lng - a.lng) * mx;
        const py = (lat - a.lat) * my;
        const bx = (b.lng - a.lng) * mx;
        const by = (b.lat - a.lat) * my;
        const denom = bx * bx + by * by;
        let t = denom === 0 ? 0 : (px * bx + py * by) / denom;
        t = Math.max(0, Math.min(1, t));
        const nearestLat = a.lat + t * (b.lat - a.lat);
        const nearestLng = a.lng + t * (b.lng - a.lng);
        return {
            distance: haversine(lat, lng, nearestLat, nearestLng),
            lat: nearestLat,
            lng: nearestLng,
            t,
        };
    }

    async start(trail, geojson) {
        this.stopWatch();
        this.setTrail(trail, geojson);
        if (!navigator.geolocation) {
            this.setStatus('GPS nije dostupan na ovom uređaju.', true);
            return;
        }
        this.active = true;
        if (this.el.start) this.el.start.hidden = true;
        if (this.el.stop) this.el.stop.hidden = false;
        this.setStatus('Tražim GPS signal…');
        this.beginWatch();
    }

    beginWatch() {
        if (this.watchId !== null) return;
        if (!navigator.geolocation) {
            this.setStatus('GPS nije dostupan na ovom uređaju.', true);
            return;
        }
        this.active = true;
        this.watchId = navigator.geolocation.watchPosition(
            (position) => this.onPosition(position),
            (error) => {
                const message = error.code === 1
                    ? 'Pristup lokaciji je odbijen. Dozvolite lokaciju za vođenje.'
                    : error.code === 3
                        ? 'GPS signal je istekao. Izađite na otvoreno.'
                        : 'Lokacija trenutno nije dostupna.';
                this.setStatus(message, true);
                showToast(message);
            },
            { enableHighAccuracy: true, maximumAge: 1500, timeout: 20000 }
        );
    }

    onPosition(position) {
        if (!this.route) return;
        const c = position.coords;
        const nearest = this.nearest(c.latitude, c.longitude);
        if (!nearest) return;
        this.last = { lat: c.latitude, lng: c.longitude, accuracy: c.accuracy, nearest };

        this.map.setGuidePosition(c.latitude, c.longitude, c.accuracy);
        this.map.setGuideTarget(c.latitude, c.longitude, nearest.lat, nearest.lng);

        const distance = nearest.distance;
        const startDistance = this.route.start
            ? haversine(c.latitude, c.longitude, this.route.start.lat, this.route.start.lng)
            : null;
        const startBearing = this.route.start
            ? bearingDegrees(c.latitude, c.longitude, this.route.start.lat, this.route.start.lng)
            : null;
        const bearing = bearingDegrees(c.latitude, c.longitude, nearest.lat, nearest.lng);
        const total = this.route.total || 0;
        const progress = total > 0 ? Math.min(total, nearest.progress) : 0;
        const percent = total > 0 ? Math.max(0, Math.min(100, (progress / total) * 100)) : 0;

        let status = 'Van ste staze. Pratite strelicu do najbliže tačke.';
        let stateClass = 'is-off';
        if (distance <= 50) {
            status = 'Na stazi ste. Nastavite dalje.';
            stateClass = 'is-on';
        } else if (distance <= 250) {
            status = 'Blizu ste staze. Usmerite se ka ruti.';
            stateClass = 'is-near';
        }

        if (this.el.status) {
            this.el.status.textContent = status;
            this.el.status.className = `guide-status ${stateClass}`;
        }
        if (this.el.distance) this.el.distance.textContent = formatShortDistance(distance) || '—';
        if (this.el.startDistance) {
            this.el.startDistance.textContent = startDistance !== null ? formatShortDistance(startDistance) : '—';
        }
        if (this.el.progress) {
            this.el.progress.textContent = total > 0
                ? `${formatNumber(progress / 1000, 1) || '0'} / ${formatNumber(total / 1000, 1) || '0'} km`
                : 'nije dostupno';
        }
        if (this.el.progressBar) this.el.progressBar.style.width = `${percent}%`;
        if (this.el.bearing) this.el.bearing.textContent = `${Math.round(bearing)}° · ${compass(bearing)}`;
        if (this.el.arrow) this.el.arrow.style.transform = `rotate(${bearing}deg)`;
        if (this.el.coords) {
            this.el.coords.textContent = `${c.latitude.toFixed(6)}, ${c.longitude.toFixed(6)} · tačnost ${formatShortDistance(c.accuracy) || '—'}`;
        }
        if (this.el.startHint) {
            this.el.startHint.textContent = startBearing !== null && startDistance > 30
                ? `Početak staze je ${formatShortDistance(startDistance)} na ${Math.round(startBearing)}°.`
                : 'Na početku ste staze.';
        }
    }

    setStatus(message, error = false) {
        if (!this.el.status) return;
        this.el.status.textContent = message;
        this.el.status.className = 'guide-status' + (error ? ' is-off' : '');
    }

    stop() {
        this.stopWatch();
        this.active = false;
        if (this.el.start) this.el.start.hidden = false;
        if (this.el.stop) this.el.stop.hidden = true;
        this.setStatus('Vođenje je zaustavljeno.');
        this.map.clearGuide();
    }

    close() {
        this.stop();
        this.el.panel.hidden = true;
    }

    stopWatch() {
        if (this.watchId !== null) {
            navigator.geolocation.clearWatch(this.watchId);
            this.watchId = null;
        }
    }
}

function compass(degrees) {
    const labels = ['S', 'SI', 'I', 'JI', 'J', 'JZ', 'Z', 'SZ'];
    return labels[Math.round((((degrees % 360) + 360) % 360) / 45) % 8];
}
