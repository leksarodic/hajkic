<?php

declare(strict_types=1);

/**
 * Import selected OpenStreetMap toponyms (drinking water, springs, churches,
 * peaks, viewpoints, huts, shelters, picnic sites, caves, lakes).
 *
 * Only features within a configurable distance of a known trail are kept, so
 * the map stays useful for hikers and does not carry tens of thousands of
 * unrelated points. Data is cached and the script is CLI-only.
 *
 * Usage:
 *   php scripts/import-osm-pois.php
 *   php scripts/import-osm-pois.php --force
 *   php scripts/import-osm-pois.php --category=drinking_water --force
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require dirname(__DIR__) . '/includes/bootstrap.php';

$force = in_array('--force', $argv ?? [], true);
$onlyCategory = null;
$nearMeters = 700.0;
foreach ($argv ?? [] as $arg) {
    if (str_starts_with($arg, '--category=')) {
        $onlyCategory = substr($arg, 11);
    }
    if (str_starts_with($arg, '--near=')) {
        $nearMeters = max(100.0, (float) substr($arg, 7));
    }
}

$config = (array) config('osm', []);
$endpoint = (string) ($config['endpoint'] ?? 'https://overpass-api.de/api/interpreter');
$bbox = (array) ($config['bbox'] ?? [42.0, 18.4, 46.3, 23.4]);
$categories = (array) ($config['categories'] ?? []);
if ($onlyCategory !== null) {
    $categories = isset($categories[$onlyCategory]) ? [$onlyCategory => $categories[$onlyCategory]] : [];
    if ($categories === []) {
        fwrite(STDERR, "Nepoznata kategorija: {$onlyCategory}\n");
        exit(1);
    }
}
if ($categories === []) {
    fwrite(STDERR, "Nema konfigurisanih OSM kategorija.\n");
    exit(1);
}

$repo = new Hajkic\Data\TrailRepository();
$index = hajkic_read_json($repo->indexPath());
if ($index === null) {
    fwrite(STDERR, "Dataset staza nije pronađen. Pokrenite import-pss.php pre toponima.\n");
    exit(1);
}

/** @var list<array{slug:string,segments:list<list<array{0:float,1:float}>>,bbox:array{0:float,1:float,2:float,3:float}}> $trailGeometry */
$trailGeometry = [];
foreach ($index['trails'] as $entry) {
    $slug = (string) ($entry['slug'] ?? '');
    if ($slug === '') {
        continue;
    }
    $trail = $repo->load($slug);
    if ($trail === null) {
        continue;
    }
    $segments = [];
    $minLon = $minLat = INF;
    $maxLon = $maxLat = -INF;
    foreach ((array) ($trail['geometry']['overview_lines'] ?? []) as $line) {
        $segments[] = array_map(static fn ($coord) => [(float) $coord[0], (float) $coord[1]], $line);
        foreach ($line as $coord) {
            $minLon = min($minLon, (float) $coord[0]);
            $maxLon = max($maxLon, (float) $coord[0]);
            $minLat = min($minLat, (float) $coord[1]);
            $maxLat = max($maxLat, (float) $coord[1]);
        }
    }
    if ($segments !== []) {
        $trailGeometry[] = [
            'slug' => $slug,
            'segments' => $segments,
            'bbox' => [$minLon, $minLat, $maxLon, $maxLat],
        ];
    }
}

/**
 * Distance from a point to a segment in metres (local equirectangular).
 *
 * @param array{0:float,1:float} $point
 * @param array{0:float,1:float} $a
 * @param array{0:float,1:float} $b
 */
function poiPointSegmentMeters(array $point, array $a, array $b): float
{
    $lat0 = deg2rad(($a[1] + $b[1]) / 2);
    $mx = 111320.0 * cos($lat0);
    $my = 110574.0;
    $px = ($point[0] - $a[0]) * $mx;
    $py = ($point[1] - $a[1]) * $my;
    $bx = ($b[0] - $a[0]) * $mx;
    $by = ($b[1] - $a[1]) * $my;
    $denom = $bx * $bx + $by * $by;
    if ($denom == 0.0) {
        return sqrt($px * $px + $py * $py);
    }
    $t = max(0.0, min(1.0, ($px * $bx + $py * $by) / $denom));
    $dx = $px - $t * $bx;
    $dy = $py - $t * $by;
    return sqrt($dx * $dx + $dy * $dy);
}

/**
 * Find the nearest trail and distance for a point, with a cheap bbox prefilter.
 *
 * @return array{slug:?string,distance:?float}
 */
function poiNearestTrail(array $point, array $trailGeometry, float $bboxPad = 0.01): array
{
    $bestSlug = null;
    $bestDistance = INF;
    foreach ($trailGeometry as $trail) {
        $bbox = $trail['bbox'];
        if ($point[0] < $bbox[0] - $bboxPad || $point[0] > $bbox[2] + $bboxPad
            || $point[1] < $bbox[1] - $bboxPad || $point[1] > $bbox[3] + $bboxPad) {
            continue;
        }
        foreach ($trail['segments'] as $segment) {
            $count = count($segment);
            for ($i = 1; $i < $count; $i++) {
                $distance = poiPointSegmentMeters($point, $segment[$i - 1], $segment[$i]);
                if ($distance < $bestDistance) {
                    $bestDistance = $distance;
                    $bestSlug = $trail['slug'];
                }
            }
        }
    }

    return ['slug' => $bestSlug, 'distance' => is_finite($bestDistance) ? $bestDistance : null];
}

function overpassFetch(string $endpoint, string $query, string $cachePath, bool $force): ?string
{
    if (!$force && is_file($cachePath) && (time() - (int) filemtime($cachePath)) < 86400 * 30) {
        $cached = @file_get_contents($cachePath);
        if ($cached !== false && str_contains($cached, '"elements"')) {
            return $cached;
        }
    }

    $attempts = 0;
    while ($attempts < 4) {
        $attempts++;
        $ch = curl_init($endpoint);
        if ($ch === false) {
            return null;
        }
        curl_setopt_array($ch, [
            CURLOPT_POST => true,
            CURLOPT_POSTFIELDS => http_build_query(['data' => $query]),
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_TIMEOUT => 240,
            CURLOPT_CONNECTTIMEOUT => 20,
            CURLOPT_USERAGENT => 'HajkicPoiImporter/1.0 (+https://github.com/leksarodic/hajkic)',
            CURLOPT_HTTPHEADER => ['Accept: application/json'],
        ]);
        $body = curl_exec($ch);
        $status = (int) curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        $error = curl_error($ch);

        if (is_string($body) && $status === 200 && str_contains($body, '"elements"') && !str_starts_with(trim($body), '#')) {
            hajkic_write_atomic($cachePath, $body);
            return $body;
        }

        fwrite(STDERR, sprintf("  Overpass pokušaj %d nije uspeo (HTTP %d%s).\n", $attempts, $status, $error !== '' ? ', ' . $error : ''));
        sleep(10 * $attempts);
    }

    return null;
}

$allFeatures = [];
$counts = [];
$rawCounts = [];
$started = microtime(true);
$outDir = $repo->dataDir() . '/pois';
hajkic_ensure_dir($outDir);
$cacheDir = HAJKIC_ROOT . '/storage/cache/osm';
hajkic_ensure_dir($cacheDir);

foreach ($categories as $key => $category) {
    $label = (string) ($category['label'] ?? $key);
    $selectors = (array) ($category['selectors'] ?? []);
    if ($selectors === []) {
        continue;
    }

    $parts = [];
    foreach ($selectors as $selector) {
        $parts[] = 'nwr' . $selector . '(' . implode(',', array_map('strval', $bbox)) . ');';
    }
    $query = "[out:json][timeout:180];\n(\n  " . implode("\n  ", $parts) . "\n);\nout center tags;";

    echo "Kategorija: {$label}\n";
    $body = overpassFetch($endpoint, $query, $cacheDir . '/' . preg_replace('/[^a-z0-9_-]/', '-', $key) . '.json', $force);
    if ($body === null) {
        fwrite(STDERR, "  Preskočeno: Overpass nije vratio podatke.\n");
        continue;
    }

    try {
        $json = json_decode($body, true, 512, JSON_THROW_ON_ERROR);
    } catch (JsonException) {
        fwrite(STDERR, "  Preskočeno: neispravan JSON.\n");
        continue;
    }

    $elements = (array) ($json['elements'] ?? []);
    $rawCounts[$key] = count($elements);
    $kept = 0;
    $seen = [];

    foreach ($elements as $element) {
        if (!is_array($element)) {
            continue;
        }
        $type = (string) ($element['type'] ?? '');
        $id = $element['id'] ?? null;
        if ($id === null) {
            continue;
        }
        $dedupe = $type . '/' . $id;
        if (isset($seen[$dedupe])) {
            continue;
        }
        $seen[$dedupe] = true;

        $lat = $element['lat'] ?? $element['center']['lat'] ?? null;
        $lon = $element['lon'] ?? $element['center']['lon'] ?? null;
        if (!is_numeric($lat) || !is_numeric($lon)) {
            continue;
        }
        $lat = (float) $lat;
        $lon = (float) $lon;
        if ($lat < -90 || $lat > 90 || $lon < -180 || $lon > 180) {
            continue;
        }

        $tags = (array) ($element['tags'] ?? []);
        $name = $tags['name:sr-Latn'] ?? $tags['name:sr'] ?? $tags['name'] ?? null;
        $name = is_string($name) ? hajkic_clean_text($name) : null;

        $nearest = poiNearestTrail([$lon, $lat], $trailGeometry);
        if ($nearest['distance'] === null || $nearest['distance'] > $nearMeters) {
            continue;
        }

        $ele = null;
        if (isset($tags['ele']) && is_numeric($tags['ele'])) {
            $ele = round((float) $tags['ele'], 1);
        }

        $allFeatures[] = [
            'type' => 'Feature',
            'geometry' => ['type' => 'Point', 'coordinates' => [round($lon, 6), round($lat, 6)]],
            'properties' => [
                'category' => $key,
                'name' => $name,
                'ele' => $ele,
                'description' => isset($tags['description']) && is_string($tags['description']) ? mb_substr($tags['description'], 0, 240) : null,
                'opening_hours' => isset($tags['opening_hours']) && is_string($tags['opening_hours']) ? $tags['opening_hours'] : null,
                'fee' => isset($tags['fee']) && is_string($tags['fee']) ? $tags['fee'] : null,
                'access' => isset($tags['access']) && is_string($tags['access']) ? $tags['access'] : null,
                'website' => isset($tags['website']) && is_string($tags['website']) ? $tags['website'] : null,
                'osm_type' => $type,
                'osm_id' => (int) $id,
                'osm_url' => 'https://www.openstreetmap.org/' . $type . '/' . $id,
                'nearest_trail' => $nearest['slug'],
                'trail_distance_m' => round((float) $nearest['distance']),
            ],
        ];
        $kept++;
    }

    $counts[$key] = $kept;
    echo "  {$rawCounts[$key]} OSM zapisa, {$kept} u pojasu od " . (int) $nearMeters . " m oko staza.\n";
    sleep(2);
}

// A partial category refresh (or a failed Overpass category) must not delete
// previously imported features. Carry over categories that were not updated.
$existingPath = $outDir . '/pois.geojson';
$existingIndex = hajkic_read_json($outDir . '/index.json');
$successful = array_keys($counts);
$existingFeatures = [];
if (is_file($existingPath)) {
    $existing = hajkic_read_json($existingPath);
    $existingFeatures = (array) ($existing['features'] ?? []);
}
$seenFeatures = [];
foreach ($allFeatures as $feature) {
    $seenFeatures[$feature['properties']['category'] . ':' . $feature['properties']['osm_type'] . ':' . $feature['properties']['osm_id']] = true;
}
foreach ($existingFeatures as $feature) {
    $category = (string) ($feature['properties']['category'] ?? '');
    if (in_array($category, $successful, true)) {
        continue;
    }
    $key = $category . ':' . ($feature['properties']['osm_type'] ?? '') . ':' . ($feature['properties']['osm_id'] ?? '');
    if (!isset($seenFeatures[$key])) {
        $allFeatures[] = $feature;
        $seenFeatures[$key] = true;
    }
}

$finalCounts = [];
foreach ($allFeatures as $feature) {
    $category = (string) ($feature['properties']['category'] ?? '');
    $finalCounts[$category] = ($finalCounts[$category] ?? 0) + 1;
}
$allCategories = (array) config('osm.categories', []);
$rawCounts = array_merge((array) ($existingIndex['raw_counts'] ?? []), $rawCounts);

$pois = [
    'type' => 'FeatureCollection',
    'metadata' => [
        'generated_at' => hajkic_now(),
        'source' => 'OpenStreetMap contributors',
        'license' => 'ODbL 1.0',
        'narrowing' => 'Only features within ' . (int) $nearMeters . ' m of a known trail geometry.',
        'categories' => array_map(static fn ($key, $cat) => [
            'key' => $key,
            'label' => (string) ($cat['label'] ?? $key),
            'color' => (string) ($cat['color'] ?? '#526050'),
            'count' => (int) ($finalCounts[$key] ?? 0),
        ], array_keys($allCategories), array_values($allCategories)),
    ],
    'features' => $allFeatures,
];

hajkic_write_atomic($outDir . '/pois.geojson', json_encode($pois, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_INVALID_UTF8_SUBSTITUTE | JSON_THROW_ON_ERROR) . "\n");
$poiIndex = [
    'generated_at' => $pois['metadata']['generated_at'],
    'source' => 'OpenStreetMap contributors',
    'license' => 'ODbL 1.0',
    'attribution' => 'Toponimi: © OpenStreetMap saradnici (ODbL)',
    'min_zoom' => (int) config('osm.min_zoom', 9),
    'near_trail_m' => (int) $nearMeters,
    'total' => count($allFeatures),
    'categories' => $pois['metadata']['categories'],
    'raw_counts' => $rawCounts,
];
hajkic_write_atomic($outDir . '/index.json', hajkic_json($poiIndex, true));

echo "\nToponimi: " . count($allFeatures) . " zapisa za " . round(microtime(true) - $started, 1) . " s.\n";
echo "Sačuvano: data/pois/pois.geojson, data/pois/index.json\n";
