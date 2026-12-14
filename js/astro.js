// Astronomische Berechnungen (Wrapper um SunCalc, global geladen).
/* global SunCalc */

const RAD = 180 / Math.PI;

// Zusätzliche Sonnenhöhen für blaue/goldene Stunde.
// Blaue Stunde: Sonne zwischen -6° und -4°, goldene Stunde: zwischen -4° und +6°.
SunCalc.addTime(-4, 'sunM4Rise', 'sunM4Set');

function toCompass(azimuthRad) {
  // SunCalc: Azimut ab Süden, westwärts positiv -> Kompass ab Norden, im Uhrzeigersinn
  return (((azimuthRad * RAD + 180) % 360) + 360) % 360;
}

export function sunPos(date, lat, lng) {
  const p = SunCalc.getPosition(date, lat, lng);
  return { az: toCompass(p.azimuth), alt: p.altitude * RAD };
}

export function moonPos(date, lat, lng) {
  const p = SunCalc.getMoonPosition(date, lat, lng);
  return { az: toCompass(p.azimuth), alt: p.altitude * RAD, distance: p.distance };
}

export function startOfDay(date) {
  const d = new Date(date.getTime());
  d.setHours(0, 0, 0, 0);
  return d;
}

function noonOf(date) {
  const d = new Date(date.getTime());
  d.setHours(12, 0, 0, 0);
  return d;
}

export function valid(d) {
  return d instanceof Date && !isNaN(d.getTime());
}

export function dayTimes(date, lat, lng) {
  const t = SunCalc.getTimes(noonOf(date), lat, lng);
  const res = {
    sunrise: t.sunrise,
    sunset: t.sunset,
    solarNoon: t.solarNoon,
    dawn: t.dawn,
    dusk: t.dusk,
    nauticalDawn: t.nauticalDawn,
    nauticalDusk: t.nauticalDusk,
    astroDawn: t.nightEnd,
    astroDusk: t.night,
    blueMorning: { start: t.dawn, end: t.sunM4Rise },
    goldenMorning: { start: t.sunM4Rise, end: t.goldenHourEnd },
    goldenEvening: { start: t.goldenHour, end: t.sunM4Set },
    blueEvening: { start: t.sunM4Set, end: t.dusk },
  };
  res.sunriseAz = valid(t.sunrise) ? sunPos(t.sunrise, lat, lng).az : null;
  res.sunsetAz = valid(t.sunset) ? sunPos(t.sunset, lat, lng).az : null;
  res.noonAlt = valid(t.solarNoon) ? sunPos(t.solarNoon, lat, lng).alt : null;
  res.dayLength = valid(t.sunrise) && valid(t.sunset) ? t.sunset - t.sunrise : null;
  const noonAlt = sunPos(noonOf(date), lat, lng).alt;
  res.polar = !valid(t.sunrise) ? (noonAlt > 0 ? 'day' : 'night') : null;
  return res;
}

export function moonTimes(date, lat, lng) {
  const t = SunCalc.getMoonTimes(startOfDay(date), lat, lng);
  return {
    rise: t.rise || null,
    set: t.set || null,
    alwaysUp: !!t.alwaysUp,
    alwaysDown: !!t.alwaysDown,
    riseAz: t.rise ? moonPos(t.rise, lat, lng).az : null,
    setAz: t.set ? moonPos(t.set, lat, lng).az : null,
  };
}

const PHASES = [
  'Neumond',
  'Zunehmende Sichel',
  'Erstes Viertel',
  'Zunehmender Mond',
  'Vollmond',
  'Abnehmender Mond',
  'Letztes Viertel',
  'Abnehmende Sichel',
];

export function moonIllum(date) {
  const m = SunCalc.getMoonIllumination(date);
  const idx = Math.round(m.phase * 8) % 8;
  return { fraction: m.fraction, phase: m.phase, name: PHASES[idx] };
}

// Bahn eines Himmelskörpers über den (lokalen) Tag, Schrittweite in Minuten.
export function dayPath(date, lat, lng, body = 'sun', stepMin = 5) {
  const start = startOfDay(date).getTime();
  const fn = body === 'sun' ? sunPos : moonPos;
  const out = [];
  for (let m = 0; m <= 24 * 60; m += stepMin) {
    const t = new Date(start + m * 60000);
    const p = fn(t, lat, lng);
    out.push({ t, min: m, az: p.az, alt: p.alt });
  }
  return out;
}

const DIRS = ['N', 'NNO', 'NO', 'ONO', 'O', 'OSO', 'SO', 'SSO', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export function compassName(az) {
  return DIRS[Math.round(az / 22.5) % 16];
}

export function fmtTime(d) {
  if (!valid(d)) return '–';
  return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
}

export function fmtDuration(ms) {
  if (ms == null || isNaN(ms)) return '–';
  const min = Math.round(ms / 60000);
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
}

export function fmtAz(az) {
  if (az == null) return '–';
  return `${az.toFixed(1)}° ${compassName(az)}`;
}

export function fmtAlt(alt) {
  if (alt == null) return '–';
  return `${alt.toFixed(1)}°`;
}

// Zielpunkt von (lat,lng) in Richtung az (Grad) nach dist Metern.
export function destination(lat, lng, az, dist) {
  const R = 6371008.8;
  const d = dist / R;
  const b = az / RAD;
  const la1 = lat / RAD;
  const lo1 = lng / RAD;
  const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
  const lo2 = lo1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
  return [la2 * RAD, lo2 * RAD];
}

// Farbe für den Himmel je nach Sonnenhöhe (für Zeitleiste etc.)
export function skyColor(alt) {
  if (alt >= 6) return '#4a90d9';
  if (alt >= -4) return '#e0a040';
  if (alt >= -6) return '#2f4f9f';
  if (alt >= -12) return '#1c2a5a';
  if (alt >= -18) return '#121a38';
  return '#0a0e1e';
}

// ---------- Mondphase zeichnen ----------

// SVG-Pfad der beleuchteten Fläche auf einer Scheibe mit Radius 1 (Mittelpunkt 0,0).
// Beleuchtete Seite zeigt nach rechts (+x); fraction = beleuchteter Anteil 0..1.
export function moonLitPath(fraction) {
  const k = Math.max(0, Math.min(1, fraction));
  const rx = Math.abs(1 - 2 * k).toFixed(4);
  const sweep = k > 0.5 ? 1 : 0; // Terminator links (Halbmond+) oder rechts (Sichel)
  return `M0 -1 A1 1 0 0 1 0 1 A${rx} 1 0 0 ${sweep} 0 -1 Z`;
}

function vec(az, alt) {
  const a = (az * Math.PI) / 180;
  const h = (alt * Math.PI) / 180;
  return [Math.sin(a) * Math.cos(h), Math.cos(a) * Math.cos(h), Math.sin(h)];
}

// Richtung der beleuchteten Mondseite für einen Betrachter, der den Mond anschaut:
// Grad im Uhrzeigersinn ab „oben“ (Zenitrichtung). Ergibt sich aus der Richtung zur Sonne.
export function brightLimbAngle(moon, sun) {
  const m = vec(moon.az, moon.alt);
  const s = vec(sun.az, sun.alt);
  const ms = m[0] * s[0] + m[1] * s[1] + m[2] * s[2];
  const t = [s[0] - ms * m[0], s[1] - ms * m[1], s[2] - ms * m[2]]; // zur Sonne, tangential
  let u = [-m[2] * m[0], -m[2] * m[1], 1 - m[2] * m[2]]; // Zenit, tangential
  const ul = Math.hypot(u[0], u[1], u[2]);
  if (ul < 1e-6) u = [Math.sin((moon.az * Math.PI) / 180), Math.cos((moon.az * Math.PI) / 180), 0];
  else u = u.map((v) => v / ul);
  // rechts = Blickrichtung × oben
  const r = [m[1] * u[2] - m[2] * u[1], m[2] * u[0] - m[0] * u[2], m[0] * u[1] - m[1] * u[0]];
  const x = t[0] * r[0] + t[1] * r[1] + t[2] * r[2];
  const y = t[0] * u[0] + t[1] * u[1] + t[2] * u[2];
  return (Math.atan2(x, y) * 180) / Math.PI;
}

// Mond als SVG (für die Karte): dunkle Scheibe mit beleuchteter Phase.
export function moonSVG(fraction, limbDeg, size, opacity = 1) {
  return `<svg width="${size}" height="${size}" viewBox="-1.15 -1.15 2.3 2.3" style="opacity:${opacity};display:block">` +
    `<circle r="1.08" fill="#000" fill-opacity=".55"/>` +
    `<circle r="1" fill="#3a4058"/>` +
    `<path d="${moonLitPath(fraction)}" fill="#eef2ff" transform="rotate(${limbDeg - 90})"/>` +
    `</svg>`;
}
