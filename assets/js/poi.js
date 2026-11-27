const STORAGE_KEY = 'hajkic.pois.v1';

/**
 * OpenStreetMap toponyms layer. Data is loaded once and only rendered above
 * the configured zoom so thousands of points do not clutter the overview.
 */
export class PoiLayer {
    constructor(map, index, geojson) {
        this.map = map;
        this.index = index || { categories: [], min_zoom: 10 };
        this.geojson = geojson;
        this.minZoom = Number(this.index.min_zoom || 10);
        this.categories = new Map((this.index.categories || []).map((item) => [item.key, item]));
        this.enabled = new Set(this.loadEnabled());
        this.cluster = null;
        this.markers = new Map();
        this.visible = false;
        this.bindZoom();
    }

    loadEnabled() {
        try {
            const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
            if (Array.isArray(saved) && saved.length) return saved;
        } catch {
            // Ignore storage errors.
        }
        return (this.index.categories || []).map((item) => item.key);
    }

    saveEnabled() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify([...this.enabled]));
        } catch {
            // Ignore storage errors.
        }
    }

    bindZoom() {
        this.map.on('zoomend', () => this.applyVisibility());
        this.applyVisibility();
    }

    build() {
        if (!this.geojson?.features?.length) return;
        if (!this.cluster) {
            this.cluster = L.markerClusterGroup({
                maxClusterRadius: 52,
                disableClusteringAtZoom: 16,
                chunkedLoading: true,
                showCoverageOnHover: false,
                spiderfyOnMaxZoom: true,
                iconCreateFunction: (cluster) => {
                    const count = cluster.getChildCount();
                    const size = count >= 100 ? 38 : count >= 10 ? 33 : 28;
                    return L.divIcon({
                        html: `<div class="poi-cluster" style="width:${size}px;height:${size}px">${count}</div>`,
                        className: '',
                        iconSize: [size, size],
                    });
                },
            });
        }

        this.markers.clear();
        this.cluster.clearLayers();
        const enabled = new Set(this.enabled);
        for (const feature of this.geojson.features) {
            const category = feature.properties?.category;
            if (!enabled.has(category)) continue;
            const [lng, lat] = feature.geometry?.coordinates || [];
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
            const meta = this.categories.get(category);
            const color = meta?.color || '#526050';
            const label = feature.properties?.name || meta?.label || category;
            const marker = L.marker([lat, lng], {
                icon: L.divIcon({
                    className: 'poi-marker-wrap',
                    html: `<span class="poi-marker" style="--poi-color:${color}"></span>`,
                    iconSize: [16, 16],
                    iconAnchor: [8, 8],
                }),
                title: label,
                alt: label,
            });
            marker.bindTooltip(escapeHtml(label), {
                className: 'hajkic-tooltip',
                direction: 'top',
                offset: [0, -7],
                opacity: 1,
            });
            marker.bindPopup(this.popup(feature, meta));
            this.markers.set(`${feature.properties?.osm_type}/${feature.properties?.osm_id}`, marker);
        }
        this.cluster.addLayers([...this.markers.values()]);
        this.applyVisibility();
    }

    popup(feature, meta) {
        const props = feature.properties || {};
        const node = document.createElement('div');
        node.className = 'poi-popup';
        const title = document.createElement('strong');
        title.textContent = props.name || meta?.label || 'Toponim';
        node.appendChild(title);
        const category = document.createElement('div');
        category.className = 'poi-popup__category';
        category.textContent = meta?.label || props.category;
        node.appendChild(category);
        if (props.ele !== null && props.ele !== undefined) {
            const ele = document.createElement('div');
            ele.textContent = `${Math.round(props.ele)} m`;
            node.appendChild(ele);
        }
        if (props.description) {
            const desc = document.createElement('p');
            desc.textContent = props.description;
            node.appendChild(desc);
        }
        if (props.opening_hours) {
            const hours = document.createElement('div');
            hours.textContent = `Radno vreme: ${props.opening_hours}`;
            node.appendChild(hours);
        }
        if (props.access === 'private' || props.access === 'no') {
            const access = document.createElement('div');
            access.className = 'poi-popup__warning';
            access.textContent = 'Pristup je označen kao ograničen.';
            node.appendChild(access);
        }
        if (props.osm_url) {
            const link = document.createElement('a');
            link.href = props.osm_url;
            link.target = '_blank';
            link.rel = 'noopener';
            link.textContent = 'OpenStreetMap';
            node.appendChild(link);
        }
        return node;
    }

    setEnabled(categories) {
        this.enabled = new Set(categories);
        this.saveEnabled();
        if (this.map.getZoom() >= this.minZoom) {
            this.build();
        } else if (this.cluster) {
            this.cluster.clearLayers();
            this.markers.clear();
        }
        this.applyVisibility();
    }

    applyVisibility() {
        if (!this.cluster) {
            if (this.map.getZoom() >= this.minZoom) this.build();
            return;
        }
        const shouldShow = this.map.getZoom() >= this.minZoom && this.enabled.size > 0;
        if (shouldShow && !this.map.hasLayer(this.cluster)) {
            if (!this.cluster.getLayers().length && this.markers.size) {
                this.cluster.addLayers([...this.markers.values()]);
            }
            this.cluster.addTo(this.map);
            this.visible = true;
        } else if (!shouldShow && this.map.hasLayer(this.cluster)) {
            this.map.removeLayer(this.cluster);
            this.visible = false;
        }
    }

    countEnabled() {
        return [...this.enabled].reduce((total, key) => total + (this.categories.get(key)?.count || 0), 0);
    }
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
