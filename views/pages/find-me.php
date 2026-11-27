<?php
/** @var array<string,mixed>|null $indexMeta */
$counts = (array) ($indexMeta['counts'] ?? []);
?>
<main class="find-page" id="main" data-page="find-me">
    <section class="find-hero">
        <div class="find-hero__inner">
            <p class="eyebrow">Pronađi me</p>
            <h1>Gde ste sada?</h1>
            <p class="find-hero__lead">
                Lokacija, nadmorska visina, najbliža staza i toponimi — sve na jednom mestu.
                Stranica radi i bez mreže kada je jednom sačuvate na telefonu.
            </p>
            <div class="find-hero__actions">
                <button type="button" class="btn btn--primary" id="find-start">
                    <?= hajkic_icon('locate') ?> Uključi lokaciju
                </button>
                <button type="button" class="btn btn--ghost" id="find-offline">
                    <?= hajkic_icon('download') ?> Sačuvaj za offline
                </button>
                <a class="btn btn--ghost" href="<?= h(url('/')) ?>"><?= hajkic_icon('pin') ?> Na mapu</a>
            </div>
            <p class="find-status" id="find-status" role="status" aria-live="polite">
                Dozvolite lokaciju da biste videli gde ste.
            </p>
            <p class="find-help">
                Safari: ako se dijalog ne pojavi, otvorite <strong>aA → Postavke veb-sajta → Lokacija</strong> i izaberite <strong>Dozvoli</strong>.
                Na računaru kompas obično nije dostupan; koristite telefon.
            </p>
            <p class="find-offline-state" id="find-offline-state" aria-live="polite"></p>
        </div>
    </section>

    <div class="find-grid">
        <section class="find-card find-card--coords" aria-labelledby="find-coords-title">
            <div class="find-card__head">
                <h2 id="find-coords-title">Vaše koordinate</h2>
                <span class="find-dot" id="find-dot"></span>
            </div>
            <div class="find-coords">
                <strong id="find-lat">—</strong>
                <strong id="find-lon">—</strong>
            </div>
            <dl class="find-facts">
                <div><dt>Tačnost</dt><dd id="find-accuracy">—</dd></div>
                <div><dt>Nadmorska visina</dt><dd id="find-altitude">—</dd></div>
                <div><dt>Brzina</dt><dd id="find-speed">—</dd></div>
                <div><dt>Pravac</dt><dd id="find-heading">—</dd></div>
                <div><dt>Vreme telefona</dt><dd id="find-time">—</dd></div>
                <div><dt>Lokalno vreme</dt><dd id="find-local-time">—</dd></div>
            </dl>
            <div class="find-copy-actions">
                <button type="button" class="btn btn--ghost btn--small" id="find-copy">Kopiraj koordinate</button>
                <button type="button" class="btn btn--ghost btn--small" id="find-copy-gss">Kopiraj poruku za GSS</button>
            </div>
            <p class="find-copy-note">Poruka za GSS se samo kopira; ne šalje se automatski.</p>
        </section>

        <section class="find-card find-card--compass" aria-labelledby="find-compass-title">
            <div class="find-card__head"><h2 id="find-compass-title">Kompas</h2></div>
            <div class="find-compass">
                <div class="find-compass__dial">
                    <span class="find-compass__n">S</span>
                    <span class="find-compass__e">I</span>
                    <span class="find-compass__s">J</span>
                    <span class="find-compass__w">Z</span>
                    <span class="find-compass__needle" id="find-needle"></span>
                </div>
                <p class="find-compass__value" id="find-compass-value">Kompas nije uključen</p>
                <button type="button" class="btn btn--ghost btn--small" id="find-compass-button">Uključi kompas</button>
                <p class="find-compass-note" id="find-compass-note"></p>
            </div>
        </section>

        <section class="find-card find-card--nearest" aria-labelledby="find-nearest-title">
            <div class="find-card__head"><h2 id="find-nearest-title">Najbliža staza</h2></div>
            <div id="find-nearest" class="find-nearest">
                <p class="find-empty">Uključite lokaciju da bismo pronašli najbližu stazu.</p>
            </div>
        </section>

        <section class="find-card find-card--pois" aria-labelledby="find-pois-title">
            <div class="find-card__head">
                <h2 id="find-pois-title">Toponimi u blizini</h2>
                <button type="button" class="find-clear-selection" id="find-poi-clear-top" hidden>Poništi izbor</button>
            </div>
            <ul class="find-pois" id="find-pois">
                <li class="find-empty">Uključite lokaciju da bismo prikazali crkve, izvore, vodu, vidikovce i druge tačke.</li>
            </ul>
        </section>

        <section class="find-card find-card--map" aria-labelledby="find-map-title">
            <div class="find-card__head">
                <h2 id="find-map-title">Karta okoline</h2>
                <span class="find-hint">interaktivna topo karta</span>
            </div>
            <div class="find-minimap-wrap">
                <div class="find-minimap find-minimap--leaflet" id="find-map">
                    <p class="find-empty">Karta se crta kada dobijemo lokaciju.</p>
                </div>
                <div class="find-map-note" id="find-map-note" hidden>Topo pločice nisu dostupne bez mreže — prikazane su staze i tačke.</div>
            </div>
            <div class="find-map-legend">
                <span><i class="find-legend-line"></i> staza</span>
                <span><i class="find-legend-user"></i> vi</span>
                <span><i class="find-legend-poi"></i> toponim</span>
                <a class="find-map-open" id="find-map-open" href="<?= h(url('/')) ?>" hidden>Otvori veliku kartu</a>
                <button type="button" class="find-map-reset" id="find-poi-clear" hidden>Prikaži moju lokaciju</button>
            </div>
            <div class="find-poi-detail" id="find-poi-detail" hidden></div>
        </section>

        <section class="find-card find-card--safety" aria-labelledby="find-safety-title">
            <div class="find-card__head"><h2 id="find-safety-title">Bezbednost</h2></div>
            <div class="find-emergency">
                <p><strong>Hitno: 112</strong></p>
                <p>Gorska služba spasavanja Srbije (GSS): <a href="tel:+38162464646">062 46 46 46</a></p>
                <p><a href="mailto:info@gss.rs">info@gss.rs</a> · <a href="https://www.gss.rs" target="_blank" rel="noopener">gss.rs</a></p>
            </div>
            <p class="find-note">
                Hajkić nije povezan sa GSS-om. U planini ne zavisite samo od telefona: ponesite mapu,
                kompas, vodu, toplu odeću i javite nekome plan kretanja.
            </p>
        </section>

        <section class="find-card find-card--offline" aria-labelledby="find-offline-title">
            <div class="find-card__head"><h2 id="find-offline-title">Offline rad</h2></div>
            <p class="find-note">
                Nakon prvog otvaranja stranica i lokalni podaci se čuvaju u pregledaču. GPS nastavlja da radi
                bez mreže; staze i tačke se crtaju iz lokalnih podataka. Topo pločice zahtevaju internet.
            </p>
            <p class="find-cache-count" id="find-cache-count">Proveravam keš…</p>
            <button type="button" class="btn btn--ghost btn--small" id="find-cache-now">Osveži offline kopiju</button>
        </section>
    </div>

    <noscript>
        <p class="find-note">Ova stranica zahteva JavaScript za GPS i offline keširanje. Kontakt GSS: 062 46 46 46.</p>
    </noscript>
</main>
