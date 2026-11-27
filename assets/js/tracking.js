import { formatNumber, haversine } from './lib/format.js';
import { showToast } from './lib/dom.js';

const STORAGE_KEY = 'hajkic.track.v1';

/**
 * Client-side GPS track recorder. Everything stays in the browser.
 */
export class Tracker {
    constructor(map, elements = {}) {
        this.map = map;
        this.el = elements;
        this.state = {
            active: false,
            paused: false,
            startedAt: 0,
            elapsedMs: 0,
            points: [],
            distance: 0,
            ascent: 0,
            descent: 0,
            lastPoint: null,
            lastElevation: null,
            currentSpeed: null,
            status: '',
        };
        this.watchId = null;
        this.timer = null;
        this.gpxUrl = null;
        this.gpxPointCount = -1;
        this.bind();
    }

    bind() {
        this.el.start?.addEventListener('click', () => this.start());
        this.el.pause?.addEventListener('click', () => this.pause());
        this.el.resume?.addEventListener('click', () => this.resume());
        this.el.stop?.addEventListener('click', () => this.stop());
        this.el.reset?.addEventListener('click', () => this.reset());
    }

    start() {
        if (!navigator.geolocation) {
            showToast('Ovaj pregledač ne podržava GPS.');
            return;
        }
        if (this.state.points.length > 0) {
            this.reset(false);
        }

        this.state = {
            active: true,
            paused: false,
            startedAt: Date.now(),
            elapsedMs: 0,
            points: [],
            distance: 0,
            ascent: 0,
            descent: 0,
            lastPoint: null,
            lastElevation: null,
            currentSpeed: null,
            status: 'Tražim GPS signal…',
        };
        this.map.clearTracking();
        this.watch();
        this.startTimer();
        this.render();
        this.save();
    }

    watch() {
        if (this.watchId !== null) return;
        this.watchId = navigator.geolocation.watchPosition(
            (position) => this.onPosition(position),
            (error) => {
                const messages = {
                    1: 'Pristup lokaciji je odbijen.',
                    2: 'Lokacija trenutno nije dostupna.',
                    3: 'GPS signal je istekao.',
                };
                this.state.status = messages[error.code] || 'GPS greška.';
                this.render();
                showToast(this.state.status);
            },
            { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 }
        );
    }

    onPosition(position) {
        if (!this.state.active) return;
        const c = position.coords;
        const accuracy = Number.isFinite(c.accuracy) ? c.accuracy : null;
        this.state.currentSpeed = c.speed !== null && Number.isFinite(c.speed) ? c.speed * 3.6 : null;
        this.map.setTrackingPosition(c.latitude, c.longitude, accuracy);

        if (this.state.paused) {
            this.state.status = 'Snimanje je pauzirano.';
            this.render();
            return;
        }

        if (accuracy !== null && accuracy > 100) {
            this.state.status = `Slab GPS signal (tačnost ${Math.round(accuracy)} m). Tačka nije sačuvana.`;
            this.render();
            return;
        }

        const point = {
            lat: c.latitude,
            lng: c.longitude,
            ele: c.altitude !== null && Number.isFinite(c.altitude) ? c.altitude : null,
            time: new Date(position.timestamp || Date.now()).toISOString(),
            accuracy,
        };
        const last = this.state.lastPoint;

        if (!last) {
            this.state.points.push(point);
            this.state.lastPoint = point;
            this.state.lastElevation = point.ele;
            this.state.status = 'Snimanje je počelo.';
            this.render();
            this.save();
            return;
        }

        const distance = haversine(last.lat, last.lng, point.lat, point.lng);
        if (distance < 2) {
            this.state.status = 'Stojite ili se krećete sporo.';
            this.render();
            return;
        }
        if (distance > 250) {
            this.state.status = 'Veliki skok GPS-a je preskočen.';
            this.render();
            return;
        }

        if (point.ele !== null && this.state.lastElevation !== null) {
            const diff = point.ele - this.state.lastElevation;
            if (Math.abs(diff) >= 3) {
                if (diff > 0) this.state.ascent += diff;
                else this.state.descent += Math.abs(diff);
                this.state.lastElevation = point.ele;
            }
        } else if (point.ele !== null) {
            this.state.lastElevation = point.ele;
        }

        this.state.points.push(point);
        this.state.distance += distance;
        this.state.lastPoint = point;
        this.state.status = `Snimljeno ${this.state.points.length} ${this.pointWord(this.state.points.length)} · tačnost ${accuracy !== null ? Math.round(accuracy) + ' m' : 'nepoznata'}.`;
        this.map.setTrackingPath(this.state.points);
        this.render();
        this.save();
    }

    pause() {
        if (!this.state.active || this.state.paused) return;
        this.state.elapsedMs += Date.now() - this.state.startedAt;
        this.state.paused = true;
        this.stopWatch();
        this.stopTimer();
        this.state.status = 'Snimanje je pauzirano.';
        this.render();
        this.save();
    }

    resume() {
        if (!this.state.active || !this.state.paused) return;
        this.state.paused = false;
        this.state.startedAt = Date.now();
        this.watch();
        this.startTimer();
        this.state.status = 'Snimanje je nastavljeno.';
        this.render();
    }

    stop() {
        if (!this.state.active) return;
        if (!this.state.paused) {
            this.state.elapsedMs += Date.now() - this.state.startedAt;
        }
        this.state.active = false;
        this.state.paused = false;
        this.stopWatch();
        this.stopTimer();
        this.state.status = this.state.points.length
            ? `Snimak zaustavljen · ${this.state.points.length} ${this.pointWord(this.state.points.length)}.`
            : 'Snimak je zaustavljen bez sačuvanih tačaka.';
        this.render();
        this.save();
        showToast('Snimanje je zaustavljeno.');
    }

    reset(confirm = true) {
        if (confirm && this.state.points.length && !window.confirm('Obrisati sačuvani snimak?')) {
            return;
        }
        this.stopWatch();
        this.stopTimer();
        this.map.clearTracking();
        this.state = {
            active: false,
            paused: false,
            startedAt: 0,
            elapsedMs: 0,
            points: [],
            distance: 0,
            ascent: 0,
            descent: 0,
            lastPoint: null,
            lastElevation: null,
            currentSpeed: null,
            status: '',
        };
        try {
            localStorage.removeItem(STORAGE_KEY);
        } catch {
            // Storage can be unavailable in private modes.
        }
        this.render();
    }

    restore() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return false;
            const saved = JSON.parse(raw);
            if (!Array.isArray(saved.points) || !saved.points.length) return false;
            this.state.active = false;
            this.state.paused = false;
            this.state.startedAt = 0;
            this.state.elapsedMs = Number(saved.elapsedMs) || 0;
            this.state.points = saved.points;
            this.state.distance = Number(saved.distance) || 0;
            this.state.ascent = Number(saved.ascent) || 0;
            this.state.descent = Number(saved.descent) || 0;
            this.state.lastPoint = saved.points[saved.points.length - 1];
            this.state.lastElevation = this.state.lastPoint.ele ?? null;
            this.state.status = 'Sačuvan snimak sa ovog telefona.';
            this.map.setTrackingPath(this.state.points);
            const last = this.state.lastPoint;
            this.map.setTrackingPosition(last.lat, last.lng, last.accuracy ?? null);
            this.render();
            return true;
        } catch {
            return false;
        }
    }

    startTimer() {
        this.stopTimer();
        this.timer = window.setInterval(() => this.render(), 1000);
    }

    stopTimer() {
        if (this.timer !== null) {
            window.clearInterval(this.timer);
            this.timer = null;
        }
    }

    stopWatch() {
        if (this.watchId !== null) {
            navigator.geolocation.clearWatch(this.watchId);
            this.watchId = null;
        }
    }

    elapsed() {
        return this.state.elapsedMs + (this.state.active && !this.state.paused ? Date.now() - this.state.startedAt : 0);
    }

    gpx() {
        if (!this.state.points.length) return null;
        const esc = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]);
        const points = this.state.points.map((point) => {
            const ele = point.ele !== null && point.ele !== undefined ? `<ele>${formatNumber(point.ele, 1)?.replace(',', '.')}</ele>` : '';
            return `<trkpt lat="${point.lat}" lon="${point.lng}">${ele}<time>${esc(point.time)}</time></trkpt>`;
        }).join('');
        return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Hajkić" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>Hajkić snimak</name><time>${new Date().toISOString()}</time></metadata>
  <trk><name>Hajkić snimak</name><trkseg>${points}</trkseg></trk>
</gpx>`;
    }

    downloadGpx() {
        const gpx = this.gpx();
        if (!gpx) return;
        const blob = new Blob([gpx], { type: 'application/gpx+xml' });
        const url = URL.createObjectURL(blob);
        const link = this.el.gpx;
        const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
        if (link) {
            link.href = url;
            link.download = `hajkic-snimak-${stamp}.gpx`;
            link.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 30000);
        }
    }

    render() {
        const s = this.state;
        const elapsed = this.elapsed();
        const seconds = Math.floor(elapsed / 1000);
        const hours = String(Math.floor(seconds / 3600)).padStart(2, '0');
        const minutes = String(Math.floor((seconds % 3600) / 60)).padStart(2, '0');
        const secs = String(seconds % 60).padStart(2, '0');
        const average = elapsed > 0 ? (s.distance / 1000) / (elapsed / 3600000) : 0;
        const coords = s.lastPoint ? `GPS: ${s.lastPoint.lat.toFixed(6)}, ${s.lastPoint.lng.toFixed(6)}` : 'Lokacija još nije primljena.';

        if (this.el.time) this.el.time.textContent = `${hours}:${minutes}:${secs}`;
        if (this.el.distance) this.el.distance.textContent = `${(s.distance / 1000).toFixed(2).replace('.', ',')} km`;
        if (this.el.speed) this.el.speed.textContent = s.currentSpeed !== null ? `${formatNumber(s.currentSpeed, 1)} km/h` : '—';
        if (this.el.average) this.el.average.textContent = elapsed > 0 ? `${formatNumber(average, 1)} km/h` : '0,0 km/h';
        if (this.el.ascent) this.el.ascent.textContent = `${formatNumber(s.ascent, 0) || '0'} m`;
        if (this.el.descent) this.el.descent.textContent = `${formatNumber(s.descent, 0) || '0'} m`;
        if (this.el.coords) this.el.coords.textContent = coords;
        if (this.el.status) this.el.status.textContent = s.status;

        const hasPoints = s.points.length > 0;
        this.setHidden(this.el.start, s.active || hasPoints);
        this.setHidden(this.el.pause, !s.active || s.paused);
        this.setHidden(this.el.resume, !s.active || !s.paused);
        this.setHidden(this.el.stop, !s.active);
        this.setHidden(this.el.reset, s.active || !hasPoints);
        this.setHidden(this.el.gpx, s.active || !hasPoints);

        if (hasPoints && (!this.gpxUrl || this.gpxPointCount !== s.points.length)) {
            if (this.gpxUrl) URL.revokeObjectURL(this.gpxUrl);
            this.gpxUrl = URL.createObjectURL(new Blob([this.gpx()], { type: 'application/gpx+xml' }));
            this.gpxPointCount = s.points.length;
            if (this.el.gpx) {
                this.el.gpx.href = this.gpxUrl;
                this.el.gpx.download = 'hajkic-snimak.gpx';
            }
        } else if (!hasPoints && this.gpxUrl) {
            URL.revokeObjectURL(this.gpxUrl);
            this.gpxUrl = null;
            this.gpxPointCount = -1;
        }
        this.el.open?.classList.toggle('is-recording', s.active && !s.paused);
        this.el.dot?.classList.toggle('is-recording', s.active && !s.paused);
        this.el.dot?.classList.toggle('is-paused', s.active && s.paused);
    }

    pointWord(count) {
        const mod10 = count % 10;
        const mod100 = count % 100;
        if (mod10 === 1 && mod100 !== 11) return 'tačka';
        if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'tačke';
        return 'tačaka';
    }

    setHidden(element, hidden) {
        if (!element) return;
        if (hidden) element.setAttribute('hidden', '');
        else element.removeAttribute('hidden');
    }

    save() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
                points: this.state.points,
                distance: this.state.distance,
                ascent: this.state.ascent,
                descent: this.state.descent,
                elapsedMs: this.elapsed(),
            }));
        } catch {
            // Ignore private-mode storage failures.
        }
    }
}
