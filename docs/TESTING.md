# Testing

## PHP

```bash
php tests/run.php
php scripts/validate-data.php
```

Covers PSS JSON extraction, metadata mapping, null handling, canonical URLs, GPX URL detection, sitemap parsing, pagination and duplicate detection, GPX parsing (tracks, segments, routes, waypoints, missing elevation, invalid files), distance/ascent calculation, GeoJSON generation, simplification, loop detection, the real local dataset and null-not-zero behaviour.

## JavaScript

```bash
npm run test:js
```

Uses Node's built-in test runner. Covers search normalization, scoring, region/mountain/difficulty/distance/elevation/GPX filters, URL parameter round-trips, active-filter removal and the elevation profile (multi-segment distances, gaps, missing elevation, sampling, nearest-point lookup).

## Browser smoke test

A Playwright smoke test can use the repository root's Playwright install:

```bash
cd /path/to/workspace
NODE_PATH=$PWD/node_modules node hajkic/tests/browser-smoke.cjs
```

Or manually verify:

1. Map loads at 1440×900 and 390×844 without horizontal overflow.
2. Search “Fruška” updates cards and URL.
3. Difficulty/region/GPX filters update the count and map dimming.
4. Clicking a card opens the panel, loads GeoJSON, fits the route and shows the profile.
5. Hovering the profile updates the dot on the map.
6. Mobile: bottom sheet peek → half → full; filter panel covers the viewport; detail panel has a fixed action bar.
7. Direct `/staza/{slug}` loads a server-rendered page with title, stats, description, JSON-LD and related trails.
8. `?trail={slug}` opens the map with that trail selected.
9. `llms.txt`, `sitemap.xml` and `og.php` return the expected content.

## Testing “Gde sam?”

Grant location permission in the browser, then press **Gde sam?** in the sidebar/sheet. The map should:

- zoom to your position with an accuracy circle;
- show a pulsing location marker;
- open “Najbliže staze” with distance and bearing to the start of the nearest trails;
- let you select a trail directly from that list.

If permission is denied, a toast explains why and the map remains usable.

## Testing AR pogled

AR needs **HTTPS** (or `localhost`), a camera, GPS and, for the compass, motion sensors.

### On a phone (recommended)

1. Open the deployed HTTPS site (e.g. the GitHub Pages URL) on the phone.
2. Open the map, select a trail from the list, and tap **AR pogled**.
3. Allow camera, location and motion/compass access.
4. On iPhone, tap **Uključi kompas** if Safari shows the motion-permission button.
5. Point the phone around you. Markers show:
   - the trail start,
   - the nearest route point,
   - nearby GPX waypoints,
   with distance and bearing.
6. Move/rotate; distances and bearings update. Close with the X or the bottom button.

### Local phone testing without a public deploy

- **Android Chrome:** enable USB port forwarding (`chrome://inspect` → Port forwarding) for `localhost:8099`, then open `http://localhost:8099` on the phone. `localhost` is treated as a secure context.
- **iPhone:** use an HTTPS tunnel (Cloudflare Tunnel, ngrok, Tailscale Serve) or deploy to Pages. Plain HTTP on a LAN IP blocks the camera and motion APIs.

### Desktop quick test (fake camera + GPS)

Use Chrome/Chromium with a fake camera and DevTools sensors:

```bash
chrome --use-fake-device-for-media-stream --use-fake-ui-for-media-stream
```

Then:

1. Start the app locally (`php -S 127.0.0.1:8099 router.php`).
2. Open DevTools → **Sensors** → set a custom location near a trail (e.g. 43.66359, 19.70858).
3. Allow camera/geolocation for `http://127.0.0.1:8099`.
4. Select a trail → **AR pogled**. The fake camera pattern should appear, with target markers and distances.
5. Device orientation is often unavailable on desktop; the UI falls back to north-relative placement and says so.

Automated example (Playwright with fake media and geolocation) is in `tests/browser-smoke.cjs`.

### Common AR failure messages

| Message | Cause |
|---|---|
| “Kamera radi samo preko HTTPS-a” | page is not HTTPS and not `localhost` |
| “Pristup kameri je odbijen” | browser camera permission denied |
| “Kompas nije dostupan” | no motion sensor/permission; targets are placed relative to north |
| “Čekam GPS signal…” | no location fix yet; move outdoors or grant location |
| “Pristup lokaciji je odbijen” | geolocation permission denied |

## Static build test

```bash
HAJKIC_BASE_URL=http://127.0.0.1:8100 HAJKIC_STATIC_BUILD=1 php scripts/build-static.php --out=_site
php -S 127.0.0.1:8100 -t _site
```

Verify `/`, `/staze`, `/o-projektu`, `/staza/{slug}/`, `/staza/{slug}`, `/?trail={slug}`, `/sitemap.xml`, `/llms.txt`, `/404.html` and an OG image.


## Tracking, find-me and toponyms

1. **Pronađi me**: open `/pronadji-me`, allow location. Check coordinates, accuracy, nearest
   trail, nearest POIs and the local topo map with trail lines and toponym dots. Turn the phone
   to test the compass; on a laptop the compass should show an information message.
   Click a nearby toponym to highlight it, show its details and draw the target line.
   Unselect it with **Poništi izbor**, the detail-panel ×, by tapping the same item again,
   by tapping empty map space, or with Escape. The map should be a real, pannable and
   zoomable OpenTopoMap tile map, not the old schematic image.
   Use **Kopiraj poruku za GSS** and check the copied text contains decimal + DMS coordinates,
   accuracy, nearest trail/toponym, time and map links.
2. **Offline find-me**: open the page once online, wait for “Sačuvano za offline”, then enable
   airplane mode and reload. The page, Leaflet shell, trail index, overview and POIs should
   load from cache; GPS still works. Topo tiles are not cached, so the map shows trail lines,
   points and an explicit offline note.
3. **Tracking**: on the map press the record button → “Počni snimanje”; walk or simulate
   movement, then check time, distance, speed, ascent/descent, accuracy and GPX. Stop and try
   the GPX download.
4. **Toponyms**: zoom to level 9+, select a trail, open the pin button. Check category
   toggles, clustering, popups and OSM attribution. At low zoom points are intentionally hidden.
5. **Mobile overflow**: at 320–414 px open the bottom sheet, filters and detail panel and confirm
   `document.documentElement.scrollWidth === innerWidth`.
6. **Basemap switch**: “Topo” is default; “Auto” switches to OpenStreetMap standard tiles.
7. **Vodi me**: select a trail, press “Vodi me”, allow location. Check on/near/off-route status,
   distance to route/start, progress bar, bearing arrow and the dashed line to the nearest route point.
   When a trail is selected, other trail lines and trail markers are hidden; toponyms remain.
8. **Safari location**: on iPhone, the page attempts the geolocation prompt on load and retries on
   the first tap. If Safari blocks it, use aA → Postavke veb-sajta → Lokacija → Dozvoli.


## Sharing previews

Open a per-trail map page such as:

```text
/mapa/debelo-brdo-pl-kuca-povlenski-kucerak-jablanik/
```

Check that the HTML contains the trail name in `<title>` and `og:title`, and that
`og:image` points to `assets/og/{slug}.png` in the static build. The image contains
the trail title, stats and actual GPX route preview. The “Kopiraj link” and “Podeli”
actions now use this shareable map URL.

GitHub Pages cannot vary HTML by query string, so old links of the form
`/?trail=slug` keep the generic preview; the page redirects real visitors to the
per-trail map URL. Use the new `/mapa/{slug}/` URL for social sharing.
