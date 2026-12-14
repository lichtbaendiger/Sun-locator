// Kameraansicht: Livebild mit eingeblendeter Sonnen- und Mondbahn, nachgeführt über Kompass/Lagesensor.
import { state, subscribe, settings } from './state.js';
import { sunPos, moonPos, moonIllum, moonLitPath, dayPath, compassName, fmtTime, valid } from './astro.js';

const $ = (id) => document.getElementById(id);
const D2R = Math.PI / 180;

let video, canvas, ctx;
let active = false; // Ansicht sichtbar
let started = false; // Benutzer hat gestartet
let useCamera = true;
let stream = null;
let raf = 0;

// Orientierung (geglättet), Weltkoordinaten: x=Ost, y=Nord, z=oben
let fwd = null; // Blickrichtung der Rückkamera
let up = null; // Oberkante des Geräts
let sensorOK = false;
let lastSensor = 0;
let iosOffset = null;

// Manuelle Steuerung (ohne Sensor)
let manualYaw = 180;
let manualPitch = 10;

let fov = settings.get('fov', 62);
let calib = settings.get('calib', 0);
let showGrid = settings.get('grid', false);

let paths = null;
let pathKey = '';

// ---------- Vektorhilfen ----------
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function dirFromAzAlt(az, alt) {
  const a = az * D2R;
  const h = alt * D2R;
  return [Math.sin(a) * Math.cos(h), Math.cos(a) * Math.cos(h), Math.sin(h)];
}

function rotZ(v, deg) {
  const d = deg * D2R;
  const c = Math.cos(d);
  const s = Math.sin(d);
  return [v[0] * c + v[1] * s, -v[0] * s + v[1] * c, v[2]];
}

// Rotationsmatrix nach W3C DeviceOrientation (Gerät -> Erde)
function rotationMatrix(alpha, beta, gamma) {
  const x = beta * D2R;
  const y = gamma * D2R;
  const z = alpha * D2R;
  const cX = Math.cos(x), cY = Math.cos(y), cZ = Math.cos(z);
  const sX = Math.sin(x), sY = Math.sin(y), sZ = Math.sin(z);
  return [
    cZ * cY - sZ * sX * sY, -cX * sZ, cY * sZ * sX + cZ * sY,
    cY * sZ + cZ * sX * sY, cZ * cX, sZ * sY - cZ * cY * sX,
    -cX * sY, sX, cX * cY,
  ];
}

function onOrientation(e) {
  if (e.alpha == null || e.beta == null || e.gamma == null) return;
  let alpha = e.alpha;
  if (e.type === 'deviceorientation' && typeof e.webkitCompassHeading === 'number') {
    // iOS: alpha ist relativ – mit Kompass auf Nord beziehen (geglätteter Versatz)
    let off = 360 - e.webkitCompassHeading - e.alpha;
    off = ((off % 360) + 540) % 360 - 180;
    if (iosOffset == null) iosOffset = off;
    else {
      let diff = ((off - iosOffset + 540) % 360) - 180;
      iosOffset += diff * 0.05;
    }
    alpha = e.alpha + iosOffset;
  } else if (e.type === 'deviceorientation' && !e.absolute && 'ondeviceorientationabsolute' in window) {
    return; // relative Werte ignorieren, wenn absolute verfügbar sind
  }
  const R = rotationMatrix(alpha, e.beta, e.gamma);
  const f = [-R[2], -R[5], -R[8]];
  const u = [R[1], R[4], R[7]];
  if (!fwd) {
    fwd = f;
    up = u;
  } else {
    fwd = norm(lerp(fwd, f, 0.25));
    up = norm(lerp(up, u, 0.25));
  }
  sensorOK = true;
  lastSensor = performance.now();
}

function attachSensors() {
  if ('ondeviceorientationabsolute' in window) {
    window.addEventListener('deviceorientationabsolute', onOrientation);
  }
  window.addEventListener('deviceorientation', onOrientation);
}

async function requestSensorPermission() {
  const DOE = window.DeviceOrientationEvent;
  if (DOE && typeof DOE.requestPermission === 'function') {
    try {
      const r = await DOE.requestPermission();
      return r === 'granted';
    } catch (e) {
      return false;
    }
  }
  return true;
}

// ---------- Kamera ----------
async function startCamera() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('Kamera wird nicht unterstützt (HTTPS nötig).');
  }
  stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  video.srcObject = stream;
  await video.play().catch(() => {});
}

function stopCamera() {
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
  video.srcObject = null;
}

async function start(withCam) {
  useCamera = withCam;
  $('cam-msg').textContent = '';
  const perm = await requestSensorPermission();
  if (!perm) $('cam-msg').textContent = 'Lagesensor nicht freigegeben – Ansicht per Ziehen steuern.';
  if (withCam) {
    try {
      await startCamera();
    } catch (e) {
      $('cam-msg').textContent = 'Kamera nicht verfügbar: ' + e.message;
      useCamera = false;
    }
  }
  started = true;
  $('cam-start').hidden = true;
  loop();
}

// ---------- Projektion ----------
function viewBasis() {
  let f, u;
  if (sensorOK && performance.now() - lastSensor < 2000) {
    f = fwd;
    u = up;
  } else {
    sensorOK = false;
    f = dirFromAzAlt(manualYaw, manualPitch);
    u = dirFromAzAlt(manualYaw, manualPitch + 90);
  }
  f = rotZ(f, calib);
  u = rotZ(u, calib);
  const r = norm(cross(f, u));
  u = norm(cross(r, f));
  return { f, u, r };
}

function makeProjector(W, H) {
  const { f, u, r } = viewBasis();
  const ang = ((screen.orientation && screen.orientation.angle) || window.orientation || 0) * D2R;
  const ca = Math.cos(ang);
  const sa = Math.sin(ang);
  let longPx = Math.max(W, H);
  if (useCamera && video.videoWidth) {
    const scale = Math.max(W / video.videoWidth, H / video.videoHeight);
    longPx = Math.max(video.videoWidth, video.videoHeight) * scale;
  }
  const focal = longPx / 2 / Math.tan((fov / 2) * D2R);
  const cx = W / 2;
  const cy = H / 2;
  // Auf den Bildschirm projizieren; Ergebnis null, wenn hinter der Kamera.
  function project(d, allowBehind = false) {
    const depth = dot(d, f);
    const x = dot(d, r);
    const y = dot(d, u);
    const sx = sensorOK ? x * ca - y * sa : x;
    const sy = sensorOK ? x * sa + y * ca : y;
    if (depth < 0.05) return allowBehind ? { behind: true, sx, sy } : null;
    return { x: cx + (focal * sx) / depth, y: cy - (focal * sy) / depth, depth };
  }
  // Blickrichtung des Bildmittelpunkts
  const viewAz = (Math.atan2(f[0], f[1]) / D2R + 360) % 360;
  const viewAlt = Math.asin(Math.max(-1, Math.min(1, f[2]))) / D2R;
  return { project, viewAz, viewAlt, focal };
}

// ---------- Zeichnen ----------
function recomputePaths() {
  const { lat, lng } = state.location;
  const key = `${state.date.toDateString()}|${lat}|${lng}`;
  if (key === pathKey) return;
  pathKey = key;
  paths = {
    sun: dayPath(state.date, lat, lng, 'sun', 5),
    moon: dayPath(state.date, lat, lng, 'moon', 10),
  };
}

function sunSegColor(alt) {
  if (alt > 6) return '#ffd23f';
  if (alt > -4) return '#f2a134';
  if (alt > -6) return '#4f74ff';
  return 'rgba(160,170,200,0.35)';
}

function drawPolyline(P, pts, styleFn, width, W) {
  let prev = null;
  let prevPt = null;
  for (const pt of pts) {
    const p = P.project(dirFromAzAlt(pt.az, pt.alt));
    if (p && prev && Math.abs(p.x - prev.x) < W * 1.5) {
      ctx.strokeStyle = styleFn(prevPt, pt);
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      ctx.lineTo(p.x, p.y);
      ctx.stroke();
    }
    prev = p;
    prevPt = pt;
  }
}

function label(text, x, y, color = '#fff', align = 'center', font = '13px system-ui') {
  ctx.font = font;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(0,0,0,0.8)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
}

function edgeArrow(P, d, W, H, color, txt) {
  const p = P.project(d, true);
  let vx, vy;
  if (p && !p.behind) {
    if (p.x >= 0 && p.x <= W && p.y >= 0 && p.y <= H) return;
    vx = p.x - W / 2;
    vy = p.y - H / 2;
  } else if (p) {
    vx = p.sx;
    vy = -p.sy;
    if (Math.hypot(vx, vy) < 1e-3) vx = 1;
  } else return;
  const a = Math.atan2(vy, vx);
  const m = 34;
  const k = Math.min((W / 2 - m) / Math.abs(Math.cos(a) || 1e-6), (H / 2 - m) / Math.abs(Math.sin(a) || 1e-6));
  const x = W / 2 + Math.cos(a) * k;
  const y = H / 2 + Math.sin(a) * k;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(a);
  ctx.fillStyle = color;
  ctx.strokeStyle = '#000';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(16, 0);
  ctx.lineTo(-8, -11);
  ctx.lineTo(-8, 11);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  label(txt, x - Math.cos(a) * 26, y - Math.sin(a) * 26, color);
}

function draw() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = canvas.clientWidth;
  const H = canvas.clientHeight;
  if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  recomputePaths();
  const P = makeProjector(W, H);
  const { lat, lng } = state.location;

  if (!useCamera) {
    // Ersatzhimmel: Horizont-Polygon
    ctx.fillStyle = '#0b1530';
    ctx.fillRect(0, 0, W, H);
    const pts = [];
    for (let a = 0; a <= 360; a += 2) {
      const p = P.project(dirFromAzAlt(a, 0));
      if (p) pts.push(p);
    }
    const nadir = P.project([0, 0, -1]);
    if (pts.length > 1 || nadir) {
      ctx.fillStyle = '#1d2216';
      ctx.beginPath();
      if (nadir && pts.length < 2) {
        ctx.rect(0, 0, W, H);
      } else {
        pts.sort((a, b) => a.x - b.x);
        ctx.moveTo(-10, H + 10);
        ctx.lineTo(-10, pts[0].y);
        for (const p of pts) ctx.lineTo(p.x, p.y);
        ctx.lineTo(W + 10, pts[pts.length - 1].y);
        ctx.lineTo(W + 10, H + 10);
      }
      ctx.fill();
    }
  }

  // Höhenraster
  if (showGrid) {
    ctx.setLineDash([3, 5]);
    for (let alt = 10; alt <= 80; alt += 10) {
      const pts = [];
      for (let a = 0; a <= 360; a += 3) pts.push({ az: a, alt });
      drawPolyline(P, pts, () => 'rgba(255,255,255,0.25)', 1, W);
      const p = P.project(dirFromAzAlt(P.viewAz, alt));
      if (p) label(`${alt}°`, p.x + 4, p.y - 8, 'rgba(255,255,255,0.7)', 'left', '11px system-ui');
    }
    for (let a = 0; a < 360; a += 15) {
      const pts = [];
      for (let alt = 0; alt <= 85; alt += 5) pts.push({ az: a, alt });
      drawPolyline(P, pts, () => 'rgba(255,255,255,0.18)', 1, W);
    }
    ctx.setLineDash([]);
  }

  // Horizont mit Kompassskala
  const hz = [];
  for (let a = 0; a <= 360; a += 2) hz.push({ az: a, alt: 0 });
  drawPolyline(P, hz, () => 'rgba(255,255,255,0.75)', 1.5, W);
  for (let a = 0; a < 360; a += 15) {
    const p = P.project(dirFromAzAlt(a, 0));
    if (!p) continue;
    const q = P.project(dirFromAzAlt(a, a % 45 === 0 ? 2.5 : 1.2));
    if (q) {
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(q.x, q.y);
      ctx.stroke();
    }
    if (a % 45 === 0) label(compassName(a), p.x, p.y + 14, a === 0 ? '#ff6b6b' : '#fff', 'center', 'bold 15px system-ui');
    else label(`${a}°`, p.x, p.y + 12, 'rgba(255,255,255,0.8)', 'center', '10px system-ui');
  }

  // Mondbahn
  drawPolyline(P, paths.moon, (a, b) => ((a.alt + b.alt) / 2 > 0 ? 'rgba(207,216,255,0.9)' : 'rgba(207,216,255,0.25)'), 2.5, W);
  for (const pt of paths.moon) {
    if (pt.min % 60 !== 0 || pt.alt < -2) continue;
    const p = P.project(dirFromAzAlt(pt.az, pt.alt));
    if (!p) continue;
    ctx.fillStyle = '#cfd8ff';
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
    ctx.fill();
    label(`${pt.t.getHours()}`, p.x, p.y + 11, '#cfd8ff', 'center', '11px system-ui');
  }

  // Sonnenbahn (Farbe: Tag / goldene / blaue Stunde)
  drawPolyline(P, paths.sun, (a, b) => sunSegColor((a.alt + b.alt) / 2), 4, W);
  for (const pt of paths.sun) {
    if (pt.min % 60 !== 0 || pt.alt < -8) continue;
    const p = P.project(dirFromAzAlt(pt.az, pt.alt));
    if (!p) continue;
    ctx.fillStyle = '#ffd23f';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    label(`${pt.t.getHours()} h`, p.x, p.y - 13, '#ffe680', 'center', 'bold 12px system-ui');
  }

  // Aktuelle Positionen
  const sp = sunPos(state.date, lat, lng);
  const mp = moonPos(state.date, lat, lng);
  const md = dirFromAzAlt(mp.az, mp.alt);
  const mpp = P.project(md);
  if (mpp) {
    // Richtung der beleuchteten Seite auf dem Bildschirm: kleiner Schritt vom Mond Richtung Sonne
    const sdir = dirFromAzAlt(sp.az, sp.alt);
    const ms = dot(sdir, md);
    const t = norm([sdir[0] - ms * md[0], sdir[1] - ms * md[1], sdir[2] - ms * md[2]]);
    const q = P.project(norm([md[0] + 0.01 * t[0], md[1] + 0.01 * t[1], md[2] + 0.01 * t[2]]));
    const limb = q ? Math.atan2(q.x - mpp.x, -(q.y - mpp.y)) : 0;
    const frac = moonIllum(state.date).fraction;
    const r = 15;
    ctx.save();
    ctx.translate(mpp.x, mpp.y);
    ctx.beginPath();
    ctx.arc(0, 0, r + 2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,0.6)';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = '#3a4058';
    ctx.fill();
    ctx.rotate(limb - Math.PI / 2);
    ctx.scale(r, r);
    ctx.fillStyle = '#eef2ff';
    ctx.fill(new Path2D(moonLitPath(frac)));
    ctx.restore();
    label(`Mond ${fmtTime(state.date)} · ${Math.round(frac * 100)} %`, mpp.x, mpp.y + 27, '#e8edff');
  }
  edgeArrow(P, md, W, H, '#cfd8ff', 'Mond');

  const sd = dirFromAzAlt(sp.az, sp.alt);
  const spp = P.project(sd);
  if (spp) {
    const g = ctx.createRadialGradient(spp.x, spp.y, 4, spp.x, spp.y, 40);
    g.addColorStop(0, 'rgba(255,230,120,0.9)');
    g.addColorStop(1, 'rgba(255,200,60,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(spp.x, spp.y, 40, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#ffd23f';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(spp.x, spp.y, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    label(`Sonne ${fmtTime(state.date)}`, spp.x, spp.y + 28, '#ffe680', 'center', 'bold 13px system-ui');
  }
  edgeArrow(P, sd, W, H, '#ffd23f', 'Sonne');

  // Fadenkreuz
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(W / 2 - 14, H / 2);
  ctx.lineTo(W / 2 - 4, H / 2);
  ctx.moveTo(W / 2 + 4, H / 2);
  ctx.lineTo(W / 2 + 14, H / 2);
  ctx.moveTo(W / 2, H / 2 - 14);
  ctx.lineTo(W / 2, H / 2 - 4);
  ctx.moveTo(W / 2, H / 2 + 4);
  ctx.lineTo(W / 2, H / 2 + 14);
  ctx.stroke();

  $('cam-info').innerHTML =
    `Blick <b>${P.viewAz.toFixed(0)}° ${compassName(P.viewAz)}</b> · Neigung <b>${P.viewAlt.toFixed(0)}°</b><br>` +
    `☀ <b>${sp.az.toFixed(1)}° / ${sp.alt.toFixed(1)}°</b> &nbsp; ☾ <b>${mp.az.toFixed(1)}° / ${mp.alt.toFixed(1)}°</b>` +
    (sensorOK ? '' : '<br><span style="color:#ffb43c">Kein Lagesensor – Ansicht durch Ziehen drehen</span>');
  lastProjector = P;
}

let lastProjector = null;

function loop() {
  cancelAnimationFrame(raf);
  if (!active || !started) return;
  draw();
  raf = requestAnimationFrame(loop);
}

// ---------- Kalibrierung ----------
function calibrateOn(body) {
  if (!lastProjector) return;
  const { lat, lng } = state.location;
  const now = new Date();
  const p = body === 'sun' ? sunPos(now, lat, lng) : moonPos(now, lat, lng);
  if (p.alt < -1) {
    alert(`${body === 'sun' ? 'Die Sonne' : 'Der Mond'} steht gerade unter dem Horizont.`);
    return;
  }
  const rawAz = lastProjector.viewAz - calib;
  let off = p.az - rawAz;
  off = ((off + 540) % 360) - 180;
  setCalib(off);
}

function setCalib(v) {
  calib = Math.max(-180, Math.min(180, v));
  settings.set('calib', calib);
  $('cal-range').value = Math.max(-45, Math.min(45, calib));
  $('cal-val').textContent = `${calib.toFixed(1)}°`;
}

function setFov(v) {
  fov = v;
  settings.set('fov', fov);
  $('fov-range').value = fov;
  $('fov-val').textContent = `${fov.toFixed(0)}°`;
}

// ---------- Init ----------
export function initCamera() {
  video = $('cam-video');
  canvas = $('cam-canvas');
  ctx = canvas.getContext('2d');
  attachSensors();

  $('cam-start-btn').addEventListener('click', () => start(true));
  $('cam-nocam-btn').addEventListener('click', () => start(false));
  $('cam-settings-btn').addEventListener('click', () => {
    $('cam-settings').hidden = !$('cam-settings').hidden;
  });
  setFov(fov);
  setCalib(calib);
  $('fov-range').addEventListener('input', (e) => setFov(+e.target.value));
  $('cal-range').addEventListener('input', (e) => setCalib(+e.target.value));
  $('cal-sun-btn').addEventListener('click', () => calibrateOn('sun'));
  $('cal-moon-btn').addEventListener('click', () => calibrateOn('moon'));
  $('grid-check').checked = showGrid;
  $('grid-check').addEventListener('change', (e) => {
    showGrid = e.target.checked;
    settings.set('grid', showGrid);
  });

  // Manuelles Drehen (Finger/Maus), falls kein Sensor
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, yaw: manualYaw, pitch: manualPitch };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag || sensorOK) return;
    const P = lastProjector;
    const degPerPx = P ? 1 / (P.focal * D2R) : 0.1;
    manualYaw = (drag.yaw - (e.clientX - drag.x) * degPerPx + 360) % 360;
    manualPitch = Math.max(-80, Math.min(85, drag.pitch + (e.clientY - drag.y) * degPerPx));
  });
  canvas.addEventListener('pointerup', () => (drag = null));
  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      setFov(Math.max(25, Math.min(110, fov + Math.sign(e.deltaY) * 2)));
    },
    { passive: false },
  );

  subscribe(() => {
    pathKey = '';
  });

  // Startrichtung manuell: zur Sonne bzw. Süden
  const sp = sunPos(state.date, state.location.lat, state.location.lng);
  manualYaw = sp.alt > -10 ? sp.az : 180;
  manualPitch = Math.max(5, Math.min(40, sp.alt));
}

export async function cameraVisible(visible) {
  active = visible;
  if (!visible) {
    cancelAnimationFrame(raf);
    stopCamera();
    return;
  }
  if (started) {
    if (useCamera && !stream) {
      try {
        await startCamera();
      } catch (e) {
        useCamera = false;
      }
    }
    loop();
  }
}
