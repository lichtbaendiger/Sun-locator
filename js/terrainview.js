// 3D-Geländesimulation: Höhenmodell (Terrarium-Kacheln) + OSM-Textur, Schattenwurf der Berge je nach Sonnenstand.
import { state, subscribe, setLocation, settings } from './state.js';
import { sunPos, moonPos, moonIllum, dayPath, compassName, fmtTime, fmtDuration } from './astro.js';
import { requestCompass, watchHeading } from './compass.js';

const $ = (id) => document.getElementById(id);
const D2R = Math.PI / 180;
const DEM_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const OSM_URL = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
const N = 3; // Kacheln pro Seite
const SEG = 255; // Gitterauflösung des Meshes

let THREE, OrbitControls;
let renderer, scene, camera, controls, sunLight, moonLight, hemi;
let terrainMesh, pin;
let container;
let visible = false;
let needsRender = true;
let loadingPromise = null;
let loadedKey = '';

// Daten des geladenen Gebiets
let area = null; // { z, x0, y0, size, grid:Float32Array, gw, minH, maxH, centerLat }

let zoom = +settings.get('tzoom', 12);
let textureMode = settings.get('ttex', 'osm');
let exaggeration = +settings.get('texag', 1);
let showPaths = settings.get('tpath', true);

// ---------- Kachelmathematik ----------
function lngToTileX(lng, z) {
  return ((lng + 180) / 360) * Math.pow(2, z);
}
function latToTileY(lat, z) {
  const r = lat * D2R;
  return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * Math.pow(2, z);
}
function tileXToLng(x, z) {
  return (x / Math.pow(2, z)) * 360 - 180;
}
function tileYToLat(y, z) {
  const n = Math.PI - (2 * Math.PI * y) / Math.pow(2, z);
  return Math.atan(Math.sinh(n)) / D2R;
}

function loadImage(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

// Weltkoordinaten (Meter) <-> geografisch
function latLngToXZ(lat, lng) {
  const tx = lngToTileX(lng, area.z);
  const ty = latToTileY(lat, area.z);
  return {
    x: ((tx - area.x0) / N - 0.5) * area.size,
    z: ((ty - area.y0) / N - 0.5) * area.size,
  };
}
function xzToLatLng(x, z) {
  const tx = area.x0 + (x / area.size + 0.5) * N;
  const ty = area.y0 + (z / area.size + 0.5) * N;
  return { lat: tileYToLat(ty, area.z), lng: tileXToLng(tx, area.z) };
}

// Höhe (Meter, ohne Überhöhung) bilinear aus dem Raster
function heightAt(x, z) {
  const gw = area.gw;
  const fx = (x / area.size + 0.5) * (gw - 1);
  const fz = (z / area.size + 0.5) * (gw - 1);
  if (fx < 0 || fz < 0 || fx > gw - 1 || fz > gw - 1) return null;
  const ix = Math.min(gw - 2, Math.floor(fx));
  const iz = Math.min(gw - 2, Math.floor(fz));
  const ax = fx - ix;
  const az = fz - iz;
  const g = area.grid;
  const i = iz * gw + ix;
  return (g[i] * (1 - ax) + g[i + 1] * ax) * (1 - az) + (g[i + gw] * (1 - ax) + g[i + gw + 1] * ax) * az;
}

// Liegt Punkt (x,z) im Geländeschatten für Sonnenrichtung az/alt?
function terrainBlocks(x, z, az, alt) {
  if (alt <= -0.5) return true;
  const h0 = heightAt(x, z);
  if (h0 == null) return false;
  const eye = h0 + 2;
  const dx = Math.sin(az * D2R);
  const dz = -Math.cos(az * D2R);
  const tanA = Math.tan(alt * D2R);
  const cell = area.size / (area.gw - 1);
  const maxDist = area.size * 1.5;
  let step = cell;
  for (let d = cell; d < maxDist; d += step) {
    const h = heightAt(x + dx * d, z + dz * d);
    if (h == null) return false;
    const curv = (d * d) / (2 * 6371000) * 0.87; // Erdkrümmung inkl. Refraktion
    if (h - curv > eye + d * tanA) return true;
    if (eye + d * tanA > area.maxH + 50) return false;
    step = cell * (d > 3000 ? 1.5 : 1);
  }
  return false;
}

// ---------- Szene ----------
async function setupThree() {
  THREE = await import('three');
  ({ OrbitControls } = await import('three/addons/controls/OrbitControls.js'));
  container = $('terrain-container');
  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(55, 1, 10, 400000);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.maxPolarAngle = 88 * D2R;
  // Immer um den gesetzten Ort drehen: kein Verschieben, Zoom Richtung Ort
  controls.enablePan = false;
  controls.zoomToCursor = false;
  controls.rotateSpeed = 0.6;
  controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_ROTATE };
  controls.addEventListener('change', () => {
    scalePin();
    needsRender = true;
  });

  hemi = new THREE.HemisphereLight(0xbfd8ff, 0x3a3020, 0.6);
  scene.add(hemi);

  sunLight = new THREE.DirectionalLight(0xffffff, 2.5);
  sunLight.castShadow = true;
  const maxTex = renderer.capabilities.maxTextureSize;
  const ms = maxTex >= 8192 ? 4096 : 2048;
  sunLight.shadow.mapSize.set(ms, ms);
  scene.add(sunLight);
  scene.add(sunLight.target);

  moonLight = new THREE.DirectionalLight(0x9fb4ff, 0);
  scene.add(moonLight);
  scene.add(moonLight.target);


  new ResizeObserver(resize).observe(container);
  resize();

  // Doppeltippen/-klick: Ort im Gelände wählen
  // Nur echte, kurze Einzeltipps zählen – kein Ziehen, Zoomen oder Mehrfinger-Gesten.
  const el = renderer.domElement;
  const downs = new Map();
  let gesture = false; // seit dem ersten Finger war mehr als ein Zeiger beteiligt
  let lastTap = null;
  el.addEventListener('pointerdown', (e) => {
    downs.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
    if (downs.size > 1) gesture = true;
  });
  const release = (e, cancelled) => {
    const d = downs.get(e.pointerId);
    downs.delete(e.pointerId);
    const wasGesture = gesture;
    if (downs.size === 0) gesture = false;
    if (cancelled || !d || wasGesture) {
      lastTap = null;
      return;
    }
    const now = performance.now();
    const moved = Math.hypot(e.clientX - d.x, e.clientY - d.y);
    if (moved > 8 || now - d.t > 300) {
      lastTap = null;
      return;
    }
    if (lastTap && now - lastTap.t < 400 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 30) {
      lastTap = null;
      pickLocation(e);
    } else {
      lastTap = { x: e.clientX, y: e.clientY, t: now };
    }
  };
  el.addEventListener('pointerup', (e) => release(e, false));
  el.addEventListener('pointercancel', (e) => release(e, true));

  let looping = false;
  const tick = () => {
    if (!visible) {
      looping = false;
      return;
    }
    if (needsRender) {
      needsRender = false;
      renderer.render(scene, camera);
    }
    requestAnimationFrame(tick);
  };
  startLoop = () => {
    if (looping) return;
    looping = true;
    requestAnimationFrame(tick);
  };
}

let startLoop = () => {};

function resize() {
  if (!renderer) return;
  const w = container.clientWidth || 1;
  const h = container.clientHeight || 1;
  renderer.setSize(w, h);
  camera.aspect = w / h;
  // Drehpunkt etwas unterhalb der Bildmitte, damit mehr Himmel (Sonnenbahn) sichtbar ist
  camera.setViewOffset(w, h, 0, -h * 0.12, w, h);
  camera.updateProjectionMatrix();
  needsRender = true;
}

function pickLocation(e) {
  if (!terrainMesh) return;
  const rect = renderer.domElement.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  const rc = new THREE.Raycaster();
  rc.setFromCamera(ndc, camera);
  const hit = rc.intersectObject(terrainMesh)[0];
  if (!hit) return;
  const ll = xzToLatLng(hit.point.x, hit.point.z);
  setLocation(ll.lat, ll.lng);
}

// ---------- Gelände laden ----------
async function loadTerrain() {
  const { lat, lng } = state.location;
  const z = zoom;
  const tx = lngToTileX(lng, z);
  const ty = latToTileY(lat, z);
  const x0 = Math.floor(tx) - 1;
  const y0 = Math.floor(ty) - 1;
  const key = `${z}|${x0}|${y0}|${textureMode}`;
  if (key === loadedKey && terrainMesh) return;

  $('terrain-loading').hidden = false;
  $('terrain-loading-text').textContent = 'Lade Höhendaten …';

  const tilesPx = 256;
  const gw = N * tilesPx;
  const demCanvas = document.createElement('canvas');
  demCanvas.width = demCanvas.height = gw;
  const dctx = demCanvas.getContext('2d', { willReadFrequently: true });
  const maxTile = Math.pow(2, z);
  const jobs = [];
  let demFail = 0;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const x = (((x0 + i) % maxTile) + maxTile) % maxTile;
      const y = y0 + j;
      if (y < 0 || y >= maxTile) continue;
      jobs.push(
        loadImage(DEM_URL(z, x, y)).then((img) => {
          if (img) dctx.drawImage(img, i * tilesPx, j * tilesPx);
          else demFail++;
        }),
      );
    }
  }
  await Promise.all(jobs);
  const px = dctx.getImageData(0, 0, gw, gw).data;
  const grid = new Float32Array(gw * gw);
  let minH = Infinity;
  let maxH = -Infinity;
  for (let k = 0; k < gw * gw; k++) {
    const r = px[k * 4];
    const g = px[k * 4 + 1];
    const b = px[k * 4 + 2];
    const a = px[k * 4 + 3];
    let h = a ? r * 256 + g + b / 256 - 32768 : 0;
    if (h < -500) h = 0;
    grid[k] = h;
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
  }
  const centerLat = tileYToLat(y0 + N / 2, z);
  const tileM = 40075016.686 / maxTile;
  const size = N * tileM * Math.cos(centerLat * D2R);
  area = { z, x0, y0, size, grid, gw, minH, maxH, centerLat };

  $('terrain-loading-text').textContent = 'Lade Kartentextur …';
  const texCanvas = await buildTexture(z, x0, y0);

  buildMesh(texCanvas);
  loadedKey = key;
  placeCamera();
  updatePin();
  updateSun();
  $('terrain-loading').hidden = true;
  if (demFail === jobs.length) {
    $('terrain-info').innerHTML = '<span style="color:#ff8a65">Höhendaten konnten nicht geladen werden (offline?).</span>';
  }
}

async function buildTexture(z, x0, y0) {
  const c = document.createElement('canvas');
  if (textureMode === 'osm') {
    const tz = Math.min(z + 1, 19);
    const f = Math.pow(2, tz - z);
    const n = N * f;
    c.width = c.height = n * 256;
    const tctx = c.getContext('2d');
    tctx.fillStyle = '#d8d4c8';
    tctx.fillRect(0, 0, c.width, c.height);
    const maxTile = Math.pow(2, tz);
    const jobs = [];
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = (((x0 * f + i) % maxTile) + maxTile) % maxTile;
        const y = y0 * f + j;
        if (y < 0 || y >= maxTile) continue;
        jobs.push(loadImage(OSM_URL(tz, x, y)).then((img) => img && tctx.drawImage(img, i * 256, j * 256)));
      }
    }
    await Promise.all(jobs);
  } else {
    // Höhenfarben
    const gw = area.gw;
    c.width = c.height = gw;
    const tctx = c.getContext('2d');
    const img = tctx.createImageData(gw, gw);
    const range = Math.max(1, area.maxH - area.minH);
    for (let k = 0; k < gw * gw; k++) {
      const t = (area.grid[k] - area.minH) / range;
      const col = reliefColor(area.grid[k], t);
      img.data[k * 4] = col[0];
      img.data[k * 4 + 1] = col[1];
      img.data[k * 4 + 2] = col[2];
      img.data[k * 4 + 3] = 255;
    }
    tctx.putImageData(img, 0, 0);
  }
  return c;
}

function reliefColor(h, t) {
  if (h <= 0.5) return [70, 110, 160];
  const stops = [
    [0, [86, 140, 70]],
    [0.35, [150, 170, 90]],
    [0.6, [170, 140, 100]],
    [0.8, [150, 130, 120]],
    [1, [245, 245, 250]],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (t <= stops[i][0]) {
      const [t0, c0] = stops[i - 1];
      const [t1, c1] = stops[i];
      const u = (t - t0) / (t1 - t0);
      return [0, 1, 2].map((k) => Math.round(c0[k] + (c1[k] - c0[k]) * u));
    }
  }
  return stops[stops.length - 1][1];
}

function buildMesh(texCanvas) {
  if (terrainMesh) {
    scene.remove(terrainMesh);
    terrainMesh.geometry.dispose();
    terrainMesh.material.map && terrainMesh.material.map.dispose();
    terrainMesh.material.dispose();
  }
  const geo = new THREE.PlaneGeometry(area.size, area.size, SEG, SEG);
  geo.rotateX(-Math.PI / 2);
  applyHeights(geo);
  const tex = new THREE.CanvasTexture(texCanvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  const mat = new THREE.MeshLambertMaterial({ map: tex });
  terrainMesh = new THREE.Mesh(geo, mat);
  terrainMesh.castShadow = true;
  terrainMesh.receiveShadow = true;
  scene.add(terrainMesh);
  configureShadowCamera();
}

function applyHeights(geo) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const h = heightAt(pos.getX(i), pos.getZ(i)) ?? 0;
    pos.setY(i, h * exaggeration);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
}

function configureShadowCamera() {
  const half = area.size * 0.72 + (area.maxH - area.minH) * exaggeration;
  const cam = sunLight.shadow.camera;
  cam.left = -half;
  cam.right = half;
  cam.top = half;
  cam.bottom = -half;
  cam.near = 1;
  cam.far = area.size * 6 + area.maxH * exaggeration * 2;
  cam.updateProjectionMatrix();
  const texel = (2 * half) / sunLight.shadow.mapSize.x;
  sunLight.shadow.bias = -0.0002;
  sunLight.shadow.normalBias = texel * 1.2;
  sunLight.shadow.radius = 2;
  scene.fog = new THREE.Fog(0x000000, area.size * 1.5, area.size * 6);
}

function placeCamera() {
  const p = latLngToXZ(state.location.lat, state.location.lng);
  const h = (heightAt(p.x, p.z) ?? 0) * exaggeration;
  controls.target.set(p.x, h, p.z);
  // Von der sonnenabgewandten Seite (Nordhalbkugel: von Norden) Richtung Sonnenbahn blicken
  const side = state.location.lat >= 0 ? -1 : 1; // -z = Norden
  camera.position.set(p.x + area.size * 0.1, h + area.size * 0.16, p.z + side * area.size * 0.72);
  camera.near = Math.max(5, area.size / 5000);
  camera.far = area.size * 10;
  camera.updateProjectionMatrix();
  controls.minDistance = area.size * 0.01;
  controls.maxDistance = area.size * 3;
  controls.update();
  scalePin();
}

// Markergrösse an den Kameraabstand anpassen (bleibt auf dem Bildschirm etwa gleich gross)
function scalePin() {
  if (!pin) return;
  const s = camera.position.distanceTo(controls.target) * 0.12;
  pin.scale.set(s, s, s);
}

// Drehpunkt auf den Ort setzen; Blickwinkel und Abstand bleiben erhalten.
function focusOn(x, y, z) {
  const offset = camera.position.clone().sub(controls.target);
  controls.target.set(x, y, z);
  camera.position.set(x, y, z).add(offset);
  controls.update();
}

function updatePin() {
  if (!area) return;
  const p = latLngToXZ(state.location.lat, state.location.lng);
  const h = (heightAt(p.x, p.z) ?? 0) * exaggeration;
  if (!pin) {
    pin = new THREE.Group();
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 1, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    stick.position.y = 0.5;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.02, 16, 12), new THREE.MeshBasicMaterial({ color: 0xff3030 }));
    head.position.y = 1;
    pin.add(stick, head);
    scene.add(pin);
  }
  pin.position.set(p.x, h, p.z);
  focusOn(p.x, h, p.z);
  scalePin();
  needsRender = true;
}

function dirVec(az, alt) {
  const a = az * D2R;
  const h = alt * D2R;
  return new THREE.Vector3(Math.sin(a) * Math.cos(h), Math.sin(h), -Math.cos(a) * Math.cos(h));
}

function skyFor(alt) {
  const c = new THREE.Color();
  if (alt > 10) c.set(0x7fb2e8);
  else if (alt > 0) c.set(0x7fb2e8).lerp(new THREE.Color(0xf0b070), 1 - alt / 10);
  else if (alt > -6) c.set(0x3a4f8f).lerp(new THREE.Color(0xf0b070), (alt + 6) / 6);
  else if (alt > -18) c.set(0x0a1020).lerp(new THREE.Color(0x3a4f8f), (alt + 18) / 12);
  else c.set(0x070a14);
  return c;
}

// Bei Überhöhung k wären Schatten k-mal zu lang. Damit die Schatten am Boden der Wirklichkeit
// entsprechen, wird die Lichthöhe angepasst: tan(h') = k · tan(h).
function effectiveAlt(alt) {
  if (exaggeration === 1 || alt <= 0) return alt;
  return Math.atan(exaggeration * Math.tan(alt * D2R)) / D2R;
}

function updateSun() {
  if (!area || !terrainMesh) return;
  const { lat, lng } = state.location;
  const sp = sunPos(state.date, lat, lng);
  const mp = moonPos(state.date, lat, lng);
  const center = new THREE.Vector3(0, ((area.minH + area.maxH) / 2) * exaggeration, 0);
  const dist = area.size * 2.5 + area.maxH * exaggeration;

  // Sonne
  const sd = dirVec(sp.az, effectiveAlt(Math.max(sp.alt, 0.3)));
  sunLight.position.copy(center).addScaledVector(sd, dist);
  sunLight.target.position.copy(center);
  const dayF = Math.max(0, Math.min(1, (sp.alt + 0.5) / 6));
  sunLight.intensity = sp.alt > -0.5 ? 0.3 + 2.4 * dayF : 0;
  const warm = new THREE.Color(0xffffff).lerp(new THREE.Color(0xffa060), 1 - Math.min(1, Math.max(0, sp.alt / 15)));
  sunLight.color.copy(warm);

  // Mond (ohne Schatten, nur Aufhellung bei Nacht)
  const mi = moonIllum(state.date);
  const md = dirVec(mp.az, effectiveAlt(Math.max(mp.alt, 0.3)));
  moonLight.position.copy(center).addScaledVector(md, dist);
  moonLight.target.position.copy(center);
  moonLight.intensity = mp.alt > 0 && sp.alt < 0 ? 0.35 * mi.fraction : 0;

  // Himmel / Umgebung
  const sky = skyFor(sp.alt);
  scene.background = sky;
  if (scene.fog) scene.fog.color.copy(sky);
  const amb = sp.alt > 0 ? 0.55 : sp.alt > -6 ? 0.2 + 0.35 * ((sp.alt + 6) / 6) : sp.alt > -18 ? 0.06 + 0.14 * ((sp.alt + 18) / 12) : 0.06;
  hemi.intensity = amb;

  updateSky(sp, mp);
  updateInfo(sp, mp);
  needsRender = true;
}

// ---------- Himmelskugel mit Sonnen- und Mondbahn ----------
let skyStatic = null; // Kugel, Raster, Bahnen (ändern sich nur mit Tag/Ort)
let skyStaticKey = '';
let skyDynamic = null; // aktuelle Sonne/Mond
let skyBase = null;
let skyR = 1;

function disposeTree(obj) {
  obj.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material) {
      if (o.material.map) o.material.map.dispose();
      o.material.dispose();
    }
  });
}

function textSprite(text, color, height) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 96;
  const g = c.getContext('2d');
  g.font = 'bold 64px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 10;
  g.strokeStyle = 'rgba(0,0,0,0.85)';
  g.strokeText(text, 128, 50);
  g.fillStyle = color;
  g.fillText(text, 128, 50);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  sp.scale.set(height * (256 / 96), height, 1);
  return sp;
}

// Punkt auf der Himmelskugel (relativ zum Ort)
function skyPoint(az, alt, r = skyR) {
  return dirVec(az, alt).multiplyScalar(r);
}

function tube(points, color, radius, opacity = 1) {
  if (points.length < 2) return null;
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal');
  const geo = new THREE.TubeGeometry(curve, Math.max(8, points.length * 3), radius, 8, false);
  const mat = new THREE.MeshBasicMaterial({ color, fog: false, transparent: opacity < 1, opacity });
  return new THREE.Mesh(geo, mat);
}

function sunColor(alt) {
  if (alt > 6) return 0xffd23f;
  if (alt > -4) return 0xf29a2e;
  return 0x4f74ff;
}

function buildSkyStatic() {
  const { lat, lng } = state.location;
  const g = new THREE.Group();
  const R = skyR;

  // Halbkugel als „Himmel“
  const dome = new THREE.Mesh(
    new THREE.SphereGeometry(R, 72, 24, 0, Math.PI * 2, 0, Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xa8c8ff, transparent: true, opacity: 0.07, side: THREE.DoubleSide, depthWrite: false, fog: false }),
  );
  dome.renderOrder = -1;
  g.add(dome);

  // Raster: Horizont, Höhenkreise (30°, 60°), Azimutlinien alle 30°
  const gridPts = [];
  const horizonPts = [];
  for (let a = 0; a < 360; a += 3) {
    horizonPts.push(skyPoint(a, 0), skyPoint(a + 3, 0));
    for (const h of [30, 60]) gridPts.push(skyPoint(a, h), skyPoint(a + 3, h));
  }
  for (let a = 0; a < 360; a += 30) {
    for (let h = 0; h < 90; h += 5) gridPts.push(skyPoint(a, h), skyPoint(a, h + 5));
  }
  g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(gridPts), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.18, fog: false, depthWrite: false })));
  g.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(horizonPts), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7, fog: false })));

  // Himmelsrichtungen
  for (const [a, t, col] of [[0, 'N', '#ff6b6b'], [90, 'O', '#ffffff'], [180, 'S', '#ffffff'], [270, 'W', '#ffffff']]) {
    const sp = textSprite(t, col, R * 0.07);
    sp.position.copy(skyPoint(a, 3, R * 1.02));
    g.add(sp);
  }

  // Sonnenbahn, nach Licht eingefärbt (Tag / goldene / blaue Stunde)
  const sunPath = dayPath(state.date, lat, lng, 'sun', 4);
  let run = [];
  let runColor = null;
  const flush = () => {
    const m = tube(run, runColor, R * 0.006);
    if (m) g.add(m);
    run = [];
  };
  for (const pt of sunPath) {
    if (pt.alt < -6) {
      if (run.length) flush();
      runColor = null;
      continue;
    }
    const col = sunColor(pt.alt);
    const p = skyPoint(pt.az, pt.alt);
    if (runColor !== null && col !== runColor) {
      run.push(p);
      flush();
    }
    runColor = col;
    run.push(p);
  }
  if (run.length) flush();

  // Mondbahn
  const moonPath = dayPath(state.date, lat, lng, 'moon', 6);
  let mrun = [];
  for (const pt of moonPath) {
    if (pt.alt > -1) mrun.push(skyPoint(pt.az, pt.alt));
    else if (mrun.length) {
      const m = tube(mrun, 0xcfd8ff, R * 0.004, 0.85);
      if (m) g.add(m);
      mrun = [];
    }
  }
  if (mrun.length) {
    const m = tube(mrun, 0xcfd8ff, R * 0.004, 0.85);
    if (m) g.add(m);
  }

  // Stundenmarken
  const dotGeo = new THREE.SphereGeometry(R * 0.011, 12, 8);
  for (const pt of sunPath) {
    if (pt.min % 60 !== 0 || pt.alt < -6) continue;
    const dot = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: 0xffe680, fog: false }));
    dot.position.copy(skyPoint(pt.az, pt.alt));
    g.add(dot);
    const lab = textSprite(`${pt.t.getHours()}h`, '#ffe680', R * 0.045);
    lab.position.copy(skyPoint(pt.az, pt.alt + 3.5));
    g.add(lab);
  }
  for (const pt of moonPath) {
    if (pt.min % 60 !== 0 || pt.alt < 0) continue;
    const dot = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: 0xcfd8ff, fog: false }));
    dot.position.copy(skyPoint(pt.az, pt.alt));
    dot.scale.setScalar(0.7);
    g.add(dot);
  }
  return g;
}

function updateSky(sp, mp) {
  const { lat, lng } = state.location;
  const p = latLngToXZ(lat, lng);
  const baseY = (heightAt(p.x, p.z) ?? 0) * exaggeration;
  // Kugel so gross, dass das ganze Gelände darin liegt
  skyR = area.size * 1.05;
  const key = `${state.date.toDateString()}|${lat}|${lng}|${loadedKey}|${exaggeration}`;
  if (!skyBase) {
    skyBase = new THREE.Group();
    scene.add(skyBase);
  }
  skyBase.position.set(p.x, baseY, p.z);
  skyBase.visible = showPaths;
  if (key !== skyStaticKey) {
    if (skyStatic) {
      skyBase.remove(skyStatic);
      disposeTree(skyStatic);
    }
    skyStatic = buildSkyStatic();
    skyBase.add(skyStatic);
    skyStaticKey = key;
  }
  if (skyDynamic) {
    skyBase.remove(skyDynamic);
    disposeTree(skyDynamic);
  }
  skyDynamic = new THREE.Group();
  const R = skyR;
  if (mp.alt > -1) {
    // Mondkugel wird von der (wahren) Sonnenrichtung beleuchtet -> zeigt die richtige Phase
    const mat = new THREE.ShaderMaterial({
      uniforms: { sunDir: { value: dirVec(sp.az, sp.alt).normalize() } },
      vertexShader: `
        varying vec3 vN;
        void main() {
          vN = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform vec3 sunDir;
        varying vec3 vN;
        void main() {
          float l = dot(normalize(vN), sunDir);
          float lit = smoothstep(-0.03, 0.03, l);
          vec3 dark = vec3(0.20, 0.22, 0.30);
          vec3 bright = vec3(0.94, 0.95, 1.0) * (0.85 + 0.15 * clamp(l, 0.0, 1.0));
          gl_FragColor = vec4(mix(dark, bright, lit), 1.0);
        }`,
    });
    const m = new THREE.Mesh(new THREE.SphereGeometry(R * 0.04, 40, 28), mat);
    m.position.copy(skyPoint(mp.az, mp.alt));
    skyDynamic.add(m);
  }
  if (sp.alt > -6) {
    const pos = skyPoint(sp.az, sp.alt);
    const s = new THREE.Mesh(new THREE.SphereGeometry(R * 0.035, 24, 16), new THREE.MeshBasicMaterial({ color: 0xffd23f, fog: false }));
    s.position.copy(pos);
    skyDynamic.add(s);
    const gc = document.createElement('canvas');
    gc.width = gc.height = 64;
    const gg = gc.getContext('2d');
    const grad = gg.createRadialGradient(32, 32, 4, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,220,100,0.9)');
    grad.addColorStop(1, 'rgba(255,200,60,0)');
    gg.fillStyle = grad;
    gg.fillRect(0, 0, 64, 64);
    const gtex = new THREE.CanvasTexture(gc);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: gtex, transparent: true, depthWrite: false, fog: false }));
    glow.scale.set(R * 0.2, R * 0.2, 1);
    glow.position.copy(pos);
    skyDynamic.add(glow);
    // Sonnenstrahl vom Ort zur Sonne
    if (sp.alt > 0) {
      const ray = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), pos]),
        new THREE.LineBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.6, fog: false }),
      );
      skyDynamic.add(ray);
    }
  }
  skyBase.add(skyDynamic);
}

// Tageswerte für den Standort unter Berücksichtigung des Geländes (gecached)
let sunWindowKey = '';
let sunWindow = null;
function terrainSunWindow() {
  const { lat, lng } = state.location;
  const key = `${state.date.toDateString()}|${lat}|${lng}|${loadedKey}`;
  if (key === sunWindowKey) return sunWindow;
  sunWindowKey = key;
  const p = latLngToXZ(lat, lng);
  const path = dayPath(state.date, lat, lng, 'sun', 2);
  let first = null;
  let last = null;
  let lit = 0;
  for (const pt of path) {
    if (pt.alt <= 0) continue;
    if (!terrainBlocks(p.x, p.z, pt.az, pt.alt)) {
      if (!first) first = pt.t;
      last = pt.t;
      lit++;
    }
  }
  sunWindow = { first, last, minutes: lit * 2 };
  return sunWindow;
}

function updateInfo(sp, mp) {
  const { lat, lng } = state.location;
  const p = latLngToXZ(lat, lng);
  let status;
  if (heightAt(p.x, p.z) == null) {
    status = '<span style="color:#ff8a65">Ort ausserhalb des geladenen Gebiets</span>';
  } else if (sp.alt <= 0) {
    status = '🌙 Sonne unter dem Horizont';
  } else if (terrainBlocks(p.x, p.z, sp.az, sp.alt)) {
    status = '⛰ Standort im <b>Geländeschatten</b>';
  } else {
    status = '☀ Standort in der <b>Sonne</b>';
  }
  const h = heightAt(p.x, p.z);
  const w = heightAt(p.x, p.z) == null ? null : terrainSunWindow();
  const win = w
    ? w.first
      ? `Direkte Sonne (Gelände): <b>${fmtTime(w.first)} – ${fmtTime(w.last)}</b> · ${fmtDuration(w.minutes * 60000)}`
      : 'Heute keine direkte Sonne am Standort'
    : '';
  $('terrain-info').innerHTML =
    `☀ <b>${sp.az.toFixed(1)}° ${compassName(sp.az)}</b> / <b>${sp.alt.toFixed(1)}°</b> &nbsp; ☾ <b>${mp.az.toFixed(0)}°</b> / <b>${mp.alt.toFixed(1)}°</b><br>` +
    `${status}${h != null ? ` · ${Math.round(h)} m ü. M.` : ''}<br>${win}<br>` +
    '<span class="muted" style="font-size:11px">Ziehen: um den Ort drehen · zwei Finger/Mausrad: zoomen · Doppeltippen: Ort wählen</span>';
}

// ---------- Kompass: Blickrichtung folgt dem Handy ----------
let compassOn = false;
let stopHeading = null;

function aimCamera(h) {
  $('terrain-compass-btn').style.setProperty('--needle', `${-h}deg`);
  if (!camera || !controls) return;
  const off = camera.position.clone().sub(controls.target);
  const horiz = Math.hypot(off.x, off.z) || 1;
  // Kamera steht dem Blick entgegengesetzt hinter dem Ort
  off.x = -Math.sin(h * D2R) * horiz;
  off.z = Math.cos(h * D2R) * horiz;
  camera.position.copy(controls.target).add(off);
  controls.update();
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
  $('terrain-compass-btn').classList.add('on');
  stopHeading = watchHeading(aimCamera, () => {
    stopCompass();
    alert('Dieses Gerät liefert keine Kompassdaten.');
  });
}

function stopCompass() {
  if (stopHeading) stopHeading();
  stopHeading = null;
  compassOn = false;
  $('terrain-compass-btn').classList.remove('on');
  $('terrain-compass-btn').style.setProperty('--needle', '0deg');
}

// ---------- Öffentliche Schnittstelle ----------
async function ensureLoaded() {
  if (!renderer) {
    $('terrain-loading').hidden = false;
    $('terrain-loading-text').textContent = '3D-Engine wird geladen …';
    await setupThree();
  }
  if (!loadingPromise) {
    loadingPromise = loadTerrain()
      .catch((e) => {
        console.error(e);
        $('terrain-loading').hidden = true;
        $('terrain-info').innerHTML = `<span style="color:#ff8a65">Fehler beim Laden: ${e.message}</span>`;
      })
      .finally(() => {
        loadingPromise = null;
      });
  }
  return loadingPromise;
}

function locationNearCenter() {
  if (!area) return false;
  const p = latLngToXZ(state.location.lat, state.location.lng);
  const lim = area.size * 0.35;
  return Math.abs(p.x) < lim && Math.abs(p.z) < lim;
}

export function initTerrain() {
  $('terrain-compass-btn').addEventListener('click', toggleCompass);
  $('terrain-settings-btn').addEventListener('click', () => {
    $('terrain-settings').hidden = !$('terrain-settings').hidden;
  });
  $('terrain-size').value = String(zoom);
  $('terrain-texture').value = textureMode;
  $('exag-range').value = exaggeration;
  $('exag-val').textContent = `${exaggeration.toFixed(1)}×`;
  $('path-check').checked = showPaths;

  $('terrain-size').addEventListener('change', (e) => {
    zoom = +e.target.value;
    settings.set('tzoom', zoom);
    if (visible) ensureLoaded();
  });
  $('terrain-texture').addEventListener('change', (e) => {
    textureMode = e.target.value;
    settings.set('ttex', textureMode);
    if (visible) ensureLoaded();
  });
  $('exag-range').addEventListener('input', (e) => {
    exaggeration = +e.target.value;
    $('exag-val').textContent = `${exaggeration.toFixed(1)}×`;
    settings.set('texag', exaggeration);
    if (terrainMesh) {
      applyHeights(terrainMesh.geometry);
      configureShadowCamera();
      updatePin();
      updateSun();
    }
  });
  $('path-check').addEventListener('change', (e) => {
    showPaths = e.target.checked;
    settings.set('tpath', showPaths);
    updateSun();
  });
  $('terrain-reload').addEventListener('click', () => {
    loadedKey = '';
    if (visible) ensureLoaded().then(() => placeCamera());
  });

  subscribe((what) => {
    if (!renderer || !area) return;
    if (what === 'location') {
      if (!locationNearCenter()) {
        if (visible) ensureLoaded();
        else loadedKey = '';
        return;
      }
      updatePin();
    }
    updateSun();
  });
}

export async function terrainVisible(v) {
  visible = v;
  if (!v) {
    if (compassOn) stopCompass();
    return;
  }
  await ensureLoaded();
  resize();
  updatePin();
  updateSun();
  needsRender = true;
  startLoop();
}
