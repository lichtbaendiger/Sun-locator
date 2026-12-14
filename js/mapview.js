// Hauptschirm: OpenStreetMap-Karte mit Sonnen-/Mondrichtungen und Datenpanel.
/* global L */
import { state, subscribe, setLocation } from './state.js';
import { requestCompass, watchHeading } from './compass.js';
import {
  sunPos, moonPos, dayTimes, moonTimes, moonIllum, dayPath, destination, valid,
  fmtTime, fmtAz, fmtAlt, fmtDuration, compassName, moonSVG, brightLimbAngle,
} from './astro.js';

const $ = (id) => document.getElementById(id);

const COLORS = {
  sun: '#ffd23f',
  rise: '#ff9a3c',
  set: '#ff5a36',
  moon: '#cfd8ff',
  moonRS: '#7f93ff',
};

let map, locMarker, overlay;

export function initMap() {
  const { lat, lng } = state.location;
  // Zoom-Knöpfe und Quellenangabe liegen ausserhalb der Karte, damit sie beim Drehen aufrecht bleiben
  map = L.map('map', { zoomControl: false, attributionControl: false }).setView([lat, lng], 14);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 }).addTo(map);
  $('zoom-in').addEventListener('click', () => map.zoomIn());
  $('zoom-out').addEventListener('click', () => map.zoomOut());
  $('map-compass-btn').addEventListener('click', toggleCompass);
  window.addEventListener('resize', () => compassOn && layoutRotation());

  overlay = L.layerGroup().addTo(map);

  locMarker = L.marker([lat, lng], {
    draggable: true,
    icon: L.divIcon({ className: '', html: '<div class="loc-marker"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
    zIndexOffset: 1000,
  }).addTo(map);
  locMarker.on('drag', (e) => {
    const p = e.target.getLatLng();
    state.location = { ...state.location, lat: p.lat, lng: p.lng };
    drawOverlay();
  });
  locMarker.on('dragend', (e) => {
    const p = e.target.getLatLng();
    setLocation(p.lat, p.lng);
    reverseName(p.lat, p.lng);
  });

  map.on('click', (e) => {
    if (compassOn) return; // in gedrehter Karte keine Ortswahl per Tippen
    setLocation(e.latlng.lat, e.latlng.lng);
    reverseName(e.latlng.lat, e.latlng.lng);
  });
  map.on('zoomend resize', drawOverlay);

  // Suche
  $('search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    search($('search-input').value.trim());
  });
  $('search-input').addEventListener('input', (e) => {
    if (!e.target.value) $('search-results').hidden = true;
  });
  $('gps-btn').addEventListener('click', () => locateGPS(true));

  // Panel ein-/ausklappen
  $('panel-handle').addEventListener('click', () => {
    $('panel').classList.toggle('collapsed');
    setTimeout(() => map.invalidateSize(), 220);
  });

  subscribe((what) => {
    if (what === 'location') {
      const { lat, lng } = state.location;
      locMarker.setLatLng([lat, lng]);
      if (compassOn) map.setView([lat, lng], map.getZoom(), { animate: false });
      else if (!map.getBounds().pad(-0.1).contains([lat, lng])) map.panTo([lat, lng]);
    }
    drawOverlay();
    renderPanel();
  });

  drawOverlay();
  renderPanel();
}

export function mapVisible() {
  if (!map) return;
  setTimeout(() => {
    map.invalidateSize();
    // Änderungen, die bei ausgeblendeter Karte passiert sind, jetzt zeichnen
    drawOverlay();
    renderPanel();
  }, 50);
}

// ---------- Kompass: Karte nach Blickrichtung des Handys drehen ----------

let compassOn = false;
let stopHeading = null;
let mapHeading = 0;

// Kartenelement auf die Diagonale vergrössern, damit beim Drehen keine Ecken leer bleiben
function layoutRotation() {
  const wrap = $('map-wrap');
  const el = $('map');
  if (compassOn) {
    const w = wrap.clientWidth;
    const h = wrap.clientHeight;
    const d = Math.ceil(Math.hypot(w, h));
    el.classList.add('rotating');
    el.style.width = `${d}px`;
    el.style.height = `${d}px`;
    el.style.left = `${(w - d) / 2}px`;
    el.style.top = `${(h - d) / 2}px`;
  } else {
    el.classList.remove('rotating');
    el.style.width = el.style.height = el.style.left = el.style.top = el.style.transform = '';
    el.style.removeProperty('--unrot');
  }
  map.invalidateSize({ pan: false });
  // Beim Ein- und Ausschalten auf den Ort zentrieren (Drehpunkt = Ort)
  map.setView([state.location.lat, state.location.lng], map.getZoom(), { animate: false });
  drawOverlay();
}

function applyHeading(h) {
  mapHeading = h;
  const el = $('map');
  el.style.transform = `rotate(${-h}deg)`;
  el.style.setProperty('--unrot', `${h}deg`);
  $('map-compass-btn').style.setProperty('--needle', `${-h}deg`);
}

function setInteractive(on) {
  const zoomMode = on ? true : 'center';
  map.options.touchZoom = zoomMode;
  map.options.scrollWheelZoom = zoomMode;
  map.options.doubleClickZoom = zoomMode;
  if (on) {
    map.dragging.enable();
    locMarker.dragging && locMarker.dragging.enable();
  } else {
    map.dragging.disable();
    locMarker.dragging && locMarker.dragging.disable();
  }
}

async function toggleCompass() {
  if (compassOn) {
    stopCompass();
    return;
  }
  const ok = await requestCompass();
  if (!ok) {
    alert('Kein Zugriff auf den Kompass (Lagesensor).');
    return;
  }
  compassOn = true;
  $('map-compass-btn').classList.add('on');
  setInteractive(false);
  layoutRotation();
  applyHeading(0);
  stopHeading = watchHeading(applyHeading, () => {
    stopCompass();
    alert('Dieses Gerät liefert keine Kompassdaten.');
  });
}

function stopCompass() {
  if (stopHeading) stopHeading();
  stopHeading = null;
  compassOn = false;
  $('map-compass-btn').classList.remove('on');
  $('map-compass-btn').style.setProperty('--needle', '0deg');
  setInteractive(true);
  layoutRotation();
}

export function mapHidden() {
  if (compassOn) stopCompass();
}

// ---------- GPS & Suche ----------

export function locateGPS(userTriggered) {
  if (!navigator.geolocation) {
    if (userTriggered) alert('GPS-Ortung wird von diesem Browser nicht unterstützt.');
    return;
  }
  $('gps-btn').textContent = '…';
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      $('gps-btn').textContent = '◎';
      const { latitude, longitude } = pos.coords;
      setLocation(latitude, longitude, 'Mein Standort');
      map.setView([latitude, longitude], Math.max(map.getZoom(), 14));
      reverseName(latitude, longitude, 'Mein Standort');
    },
    (err) => {
      $('gps-btn').textContent = '◎';
      if (userTriggered) alert('Standort konnte nicht ermittelt werden: ' + err.message);
    },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
  );
}

async function search(q) {
  const list = $('search-results');
  if (!q) return;
  // Koordinaten direkt eingegeben? "47.1, 8.2"
  const m = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (m) {
    const lat = +m[1];
    const lng = +m[2];
    setLocation(lat, lng);
    map.setView([lat, lng], Math.max(map.getZoom(), 13));
    reverseName(lat, lng);
    list.hidden = true;
    return;
  }
  list.innerHTML = '<li class="muted">Suche …</li>';
  list.hidden = false;
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=8&accept-language=de&q=${encodeURIComponent(q)}`;
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    const data = await res.json();
    list.innerHTML = '';
    if (!data.length) {
      list.innerHTML = '<li class="muted">Nichts gefunden</li>';
      return;
    }
    for (const r of data) {
      const li = document.createElement('li');
      li.tabIndex = 0;
      li.textContent = r.display_name;
      const pick = () => {
        const lat = +r.lat;
        const lng = +r.lon;
        const name = r.name || r.display_name.split(',')[0];
        setLocation(lat, lng, name);
        map.setView([lat, lng], 14);
        list.hidden = true;
        $('search-input').blur();
      };
      li.addEventListener('click', pick);
      li.addEventListener('keydown', (e) => e.key === 'Enter' && pick());
      list.appendChild(li);
    }
  } catch (e) {
    list.innerHTML = '<li class="muted">Suche fehlgeschlagen (offline?)</li>';
  }
}

let reverseTimer;
function reverseName(lat, lng, prefix) {
  clearTimeout(reverseTimer);
  reverseTimer = setTimeout(async () => {
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=14&accept-language=de&lat=${lat}&lon=${lng}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      const r = await res.json();
      const a = r.address || {};
      const place = a.village || a.town || a.city || a.hamlet || a.suburb || a.municipality || a.county || r.name;
      if (place && Math.abs(state.location.lat - lat) < 1e-9 && Math.abs(state.location.lng - lng) < 1e-9) {
        setLocation(lat, lng, prefix ? `${prefix} (${place})` : place);
      }
    } catch (e) {
      /* offline – Koordinaten als Name behalten */
    }
  }, 600);
}

// ---------- Kartenüberlagerung ----------

function metersPerPixel() {
  const z = map.getZoom();
  return (40075016.686 * Math.cos((state.location.lat * Math.PI) / 180)) / Math.pow(2, z + 8);
}

function ray(lat, lng, az, len, color, opts = {}) {
  const end = destination(lat, lng, az, len);
  return L.polyline([[lat, lng], end], {
    color,
    weight: opts.weight || 4,
    opacity: opts.opacity ?? 0.95,
    dashArray: opts.dash || null,
    interactive: false,
  });
}

function pathLine(lat, lng, path, R, color, opts = {}) {
  const segs = [];
  let cur = [];
  for (const p of path) {
    if (p.alt > 0) {
      cur.push(destination(lat, lng, p.az, R * (1 - p.alt / 90)));
    } else if (cur.length) {
      segs.push(cur);
      cur = [];
    }
  }
  if (cur.length) segs.push(cur);
  return segs.map((s) =>
    L.polyline(s, { color, weight: opts.weight || 3, opacity: 0.9, dashArray: opts.dash || null, interactive: false }),
  );
}

function drawOverlay() {
  if (!map) return;
  overlay.clearLayers();
  const { lat, lng } = state.location;
  const date = state.date;
  // sichtbare Fläche (bei gedrehter Karte ist das Kartenelement grösser)
  const wrap = $('map-wrap');
  // Karte ausgeblendet (andere Ansicht aktiv): nicht zeichnen, wird beim Einblenden nachgeholt
  if (!wrap.clientWidth || !wrap.clientHeight) return;
  const R = Math.min(wrap.clientWidth, wrap.clientHeight) * 0.42 * metersPerPixel();

  // Horizontkreis
  const circle = [];
  for (let a = 0; a <= 360; a += 5) circle.push(destination(lat, lng, a, R));
  overlay.addLayer(L.polyline(circle, { color: '#ffffff', weight: 1, opacity: 0.35, interactive: false }));
  // Himmelsrichtungen
  for (const [a, t] of [[0, 'N'], [90, 'O'], [180, 'S'], [270, 'W']]) {
    overlay.addLayer(
      L.marker(destination(lat, lng, a, R * 1.08), {
        interactive: false,
        icon: L.divIcon({ className: 'hour-label', html: `<b class="lbl">${t}</b>`, iconSize: [14, 14], iconAnchor: [5, 7] }),
      }),
    );
  }

  const t = dayTimes(date, lat, lng);
  const mt = moonTimes(date, lat, lng);

  // Mond
  const mPath = dayPath(date, lat, lng, 'moon', 10);
  pathLine(lat, lng, mPath, R, COLORS.moon, { weight: 2, dash: '6 6' }).forEach((l) => overlay.addLayer(l));
  if (mt.riseAz != null) overlay.addLayer(ray(lat, lng, mt.riseAz, R, COLORS.moonRS, { weight: 3, dash: '10 6' }));
  if (mt.setAz != null) overlay.addLayer(ray(lat, lng, mt.setAz, R, COLORS.moonRS, { weight: 3, dash: '2 6' }));

  // Sonne
  if (t.sunriseAz != null) overlay.addLayer(ray(lat, lng, t.sunriseAz, R, COLORS.rise, { weight: 4 }));
  if (t.sunsetAz != null) overlay.addLayer(ray(lat, lng, t.sunsetAz, R, COLORS.set, { weight: 4 }));
  const sPath = dayPath(date, lat, lng, 'sun', 5);
  pathLine(lat, lng, sPath, R, COLORS.sun, { weight: 3 }).forEach((l) => overlay.addLayer(l));
  // Stundenmarken auf der Sonnenbahn
  for (const p of sPath) {
    if (p.min % 60 !== 0 || p.alt <= 0) continue;
    const pos = destination(lat, lng, p.az, R * (1 - p.alt / 90));
    overlay.addLayer(L.circleMarker(pos, { radius: 3, color: '#000', weight: 1, fillColor: COLORS.sun, fillOpacity: 1, interactive: false }));
    overlay.addLayer(
      L.marker(pos, {
        interactive: false,
        icon: L.divIcon({ className: 'hour-label', html: `<span class="lbl">${p.t.getHours()}</span>`, iconSize: [16, 12], iconAnchor: [-4, 14] }),
      }),
    );
  }

  // Aktuelle Positionen (gemäss Schieberegler)
  const mp = moonPos(date, lat, lng);
  const sp = sunPos(date, lat, lng);
  overlay.addLayer(ray(lat, lng, mp.az, R, COLORS.moon, { weight: 3, opacity: mp.alt > 0 ? 0.95 : 0.4, dash: mp.alt > 0 ? null : '4 8' }));
  // Mond mit aktueller Phase; auf der Karte zeigt die beleuchtete Seite zum Sonnensymbol
  const mi = moonIllum(date);
  const moonLL = destination(lat, lng, mp.az, mp.alt > 0 ? R * (1 - mp.alt / 90) : R);
  const sunLL = destination(lat, lng, sp.az, sp.alt > 0 ? R * (1 - sp.alt / 90) : R);
  const a = map.latLngToLayerPoint(moonLL);
  const b = map.latLngToLayerPoint(sunLL);
  const limb = a.distanceTo(b) > 1 ? (Math.atan2(b.x - a.x, -(b.y - a.y)) * 180) / Math.PI : brightLimbAngle(mp, sp);
  const moonIcon = moonSVG(mi.fraction, limb, 24, mp.alt > 0 ? 1 : 0.5);
  overlay.addLayer(
    L.marker(moonLL, {
      interactive: false,
      zIndexOffset: 500,
      icon: L.divIcon({ className: '', html: moonIcon, iconSize: [24, 24], iconAnchor: [12, 12] }),
    }),
  );
  overlay.addLayer(ray(lat, lng, sp.az, R * 1.15, COLORS.sun, { weight: 5, opacity: sp.alt > 0 ? 1 : 0.4, dash: sp.alt > 0 ? null : '4 8' }));
  overlay.addLayer(
    L.circleMarker(destination(lat, lng, sp.az, sp.alt > 0 ? R * (1 - sp.alt / 90) : R), {
      radius: 9, color: '#000', weight: 2, fillColor: COLORS.sun, fillOpacity: sp.alt > 0 ? 1 : 0.35, interactive: false,
    }),
  );
}

// ---------- Datenpanel ----------

function within(d, range) {
  return valid(range.start) && valid(range.end) && d >= range.start && d <= range.end;
}

function rangeTxt(r) {
  return `${fmtTime(r.start)} – ${fmtTime(r.end)}`;
}

function renderPanel() {
  const { lat, lng, name } = state.location;
  const date = state.date;
  const sp = sunPos(date, lat, lng);
  const mp = moonPos(date, lat, lng);
  const t = dayTimes(date, lat, lng);
  const mt = moonTimes(date, lat, lng);
  const mi = moonIllum(date);

  $('loc-name').textContent = name;

  // Feste Spaltenbreiten, damit die Zeile beim Scrollen durch Zeit/Datum nicht springt
  const cell = (color, p) => `<span class="sum"><span class="dot" style="background:${color}"></span>` +
    `<b class="n w-az">${p.az.toFixed(0)}°</b><b class="n w-dir">${compassName(p.az)}</b>` +
    `<b class="n w-alt">${p.alt.toFixed(1)}°</b></span>`;
  $('panel-summary').innerHTML =
    cell('var(--sun)', sp) + cell('var(--moon)', mp) +
    `<span class="sum muted"><span>↑</span><b class="n w-t">${fmtTime(t.sunrise)}</b><span>↓</span><b class="n w-t">${fmtTime(t.sunset)}</b></span>`;

  const shadow = sp.alt > 0.5 ? `${(1 / Math.tan((sp.alt * Math.PI) / 180)).toFixed(2)} × Höhe` : '–';
  const polar = t.polar === 'day' ? 'Polartag – Sonne geht nicht unter' : t.polar === 'night' ? 'Polarnacht – Sonne geht nicht auf' : '';

  const hl = (r) => (within(date, r) ? ' class="now-row"' : '');

  $('panel-body').innerHTML = `
    <div class="card">
      <h3><span class="dot" style="background:var(--sun)"></span>Sonne · ${date.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' })} ${fmtTime(date)}</h3>
      <table>
        <tr><td class="muted">Azimut</td><td>${fmtAz(sp.az)}</td></tr>
        <tr><td class="muted">Höhe</td><td>${fmtAlt(sp.alt)}</td></tr>
        <tr><td class="muted">Schattenlänge</td><td>${shadow}</td></tr>
      </table>
    </div>
    <div class="card">
      <h3>☀ Auf- &amp; Untergang</h3>
      ${polar ? `<p class="muted">${polar}</p>` : ''}
      <table>
        <tr><td class="muted">Astron. Dämmerung</td><td>${fmtTime(t.astroDawn)}</td></tr>
        <tr><td class="muted">Naut. Dämmerung</td><td>${fmtTime(t.nauticalDawn)}</td></tr>
        <tr><td class="muted">Bürgerl. Dämmerung</td><td>${fmtTime(t.dawn)}</td></tr>
        <tr><td><span class="dot" style="background:var(--rise)"></span> Aufgang</td><td>${fmtTime(t.sunrise)} · ${fmtAz(t.sunriseAz)}</td></tr>
        <tr><td class="muted">Mittag (Höchststand)</td><td>${fmtTime(t.solarNoon)} · ${fmtAlt(t.noonAlt)}</td></tr>
        <tr><td><span class="dot" style="background:var(--set)"></span> Untergang</td><td>${fmtTime(t.sunset)} · ${fmtAz(t.sunsetAz)}</td></tr>
        <tr><td class="muted">Bürgerl. Dämmerung</td><td>${fmtTime(t.dusk)}</td></tr>
        <tr><td class="muted">Naut. Dämmerung</td><td>${fmtTime(t.nauticalDusk)}</td></tr>
        <tr><td class="muted">Astron. Dämmerung</td><td>${fmtTime(t.astroDusk)}</td></tr>
        <tr><td class="muted">Tageslänge</td><td>${fmtDuration(t.dayLength)}</td></tr>
      </table>
    </div>
    <div class="card">
      <h3>📸 Blaue &amp; goldene Stunde</h3>
      <table>
        <tr${hl(t.blueMorning)}><td><span class="dot" style="background:var(--blue)"></span> Blaue Stunde morgens</td><td>${rangeTxt(t.blueMorning)}</td></tr>
        <tr${hl(t.goldenMorning)}><td><span class="dot" style="background:var(--gold)"></span> Goldene Stunde morgens</td><td>${rangeTxt(t.goldenMorning)}</td></tr>
        <tr${hl(t.goldenEvening)}><td><span class="dot" style="background:var(--gold)"></span> Goldene Stunde abends</td><td>${rangeTxt(t.goldenEvening)}</td></tr>
        <tr${hl(t.blueEvening)}><td><span class="dot" style="background:var(--blue)"></span> Blaue Stunde abends</td><td>${rangeTxt(t.blueEvening)}</td></tr>
      </table>
      <p class="hint">Blau: Sonne −6° bis −4°, golden: −4° bis +6°.</p>
    </div>
    <div class="card">
      <h3><span class="dot" style="background:var(--moon)"></span>Mond</h3>
      <table>
        <tr><td class="muted">Azimut</td><td>${fmtAz(mp.az)}</td></tr>
        <tr><td class="muted">Höhe</td><td>${fmtAlt(mp.alt)}</td></tr>
        <tr><td class="muted">Phase</td><td>${mi.name}</td></tr>
        <tr><td class="muted">Beleuchtet</td><td>${(mi.fraction * 100).toFixed(0)} %</td></tr>
        <tr><td><span class="dot" style="background:var(--moon2)"></span> Aufgang</td><td>${mt.alwaysUp ? 'immer sichtbar' : mt.alwaysDown ? 'nicht sichtbar' : `${fmtTime(mt.rise)} · ${fmtAz(mt.riseAz)}`}</td></tr>
        <tr><td><span class="dot" style="background:var(--moon2)"></span> Untergang</td><td>${mt.alwaysUp || mt.alwaysDown ? '–' : `${fmtTime(mt.set)} · ${fmtAz(mt.setAz)}`}</td></tr>
        <tr><td class="muted">Entfernung</td><td>${Math.round(mp.distance).toLocaleString('de-DE')} km</td></tr>
      </table>
    </div>
    <div class="card">
      <h3>📍 Ort</h3>
      <table>
        <tr><td class="muted">Name</td><td>${escapeHtml(name)}</td></tr>
        <tr><td class="muted">Breite / Länge</td><td>${lat.toFixed(5)}, ${lng.toFixed(5)}</td></tr>
        <tr><td class="muted">Zeitzone</td><td>${Intl.DateTimeFormat().resolvedOptions().timeZone || 'Gerät'}</td></tr>
      </table>
      <p class="hint">Alle Zeiten in der Zeitzone dieses Geräts. Ort durch Tippen in die Karte, Verschieben der Markierung, Suche oder GPS wählen.</p>
    </div>`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}
