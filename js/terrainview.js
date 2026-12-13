// 3D-Geländesimulation: Höhenmodell (Terrarium-Kacheln) + OSM-Textur, Schattenwurf der Berge je nach Sonnenstand.
import { state, subscribe, setLocation, settings } from './state.js';
import { sunPos, moonPos, moonIllum, dayPath, compassName, fmtTime, fmtDuration } from './astro.js';

const $ = (id) => document.getElementById(id);
const D2R = Math.PI / 180;
const DEM_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
const OSM_URL = (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
const N = 3; // Kacheln pro Seite
const SEG = 255; // Gitterauflösung des Meshes

let THREE, OrbitControls;
let renderer, scene, camera, controls, sunLight, moonLight, hemi;
let terrainMesh, pin, pathGroup, sunBall, moonBall;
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
  camera = new THREE.PerspectiveCamera(50, 1, 10, 400000);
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

  pathGroup = new THREE.Group();
  scene.add(pathGroup);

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
  camera.position.set(p.x - area.size * 0.15, h + area.size * 0.3, p.z + area.size * 0.5);
  camera.near = Math.max(5, area.size / 5000);
  camera.far = area.size * 10;
  camera.updateProjectionMatrix();
  controls.minDistance = area.size * 0.01;
  controls.maxDistance = area.size * 2.5;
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

function updateSun() {
  if (!area || !terrainMesh) return;
  const { lat, lng } = state.location;
  const sp = sunPos(state.date, lat, lng);
  const mp = moonPos(state.date, lat, lng);
  const center = new THREE.Vector3(0, ((area.minH + area.maxH) / 2) * exaggeration, 0);
  const dist = area.size * 2.5 + area.maxH * exaggeration;

  // Sonne
  const sd = dirVec(sp.az, Math.max(sp.alt, 0.3));
  sunLight.position.copy(center).addScaledVector(sd, dist);
  sunLight.target.position.copy(center);
  const dayF = Math.max(0, Math.min(1, (sp.alt + 0.5) / 6));
  sunLight.intensity = sp.alt > -0.5 ? 0.3 + 2.4 * dayF : 0;
  const warm = new THREE.Color(0xffffff).lerp(new THREE.Color(0xffa060), 1 - Math.min(1, Math.max(0, sp.alt / 15)));
  sunLight.color.copy(warm);

  // Mond (ohne Schatten, nur Aufhellung bei Nacht)
  const mi = moonIllum(state.date);
  const md = dirVec(mp.az, Math.max(mp.alt, 0.3));
  moonLight.position.copy(center).addScaledVector(md, dist);
  moonLight.target.position.copy(center);
  moonLight.intensity = mp.alt > 0 && sp.alt < 0 ? 0.35 * mi.fraction : 0;

  // Himmel / Umgebung
  const sky = skyFor(sp.alt);
  scene.background = sky;
  if (scene.fog) scene.fog.color.copy(sky);
  const amb = sp.alt > 0 ? 0.55 : sp.alt > -6 ? 0.2 + 0.35 * ((sp.alt + 6) / 6) : sp.alt > -18 ? 0.06 + 0.14 * ((sp.alt + 18) / 12) : 0.06;
  hemi.intensity = amb;

  updatePaths(sp, mp);
  updateInfo(sp, mp);
  needsRender = true;
}

function updatePaths(sp, mp) {
  while (pathGroup.children.length) {
    const c = pathGroup.children.pop();
    c.geometry && c.geometry.dispose();
    c.material && c.material.dispose();
  }
  pathGroup.visible = showPaths;
  if (!showPaths) return;
  const { lat, lng } = state.location;
  const p = latLngToXZ(lat, lng);
  const base = new THREE.Vector3(p.x, (heightAt(p.x, p.z) ?? 0) * exaggeration, p.z);
  const R = area.size * 0.42;

  const addPath = (body, color) => {
    const path = dayPath(state.date, lat, lng, body, 5);
    let seg = [];
    const flush = () => {
      if (seg.length > 1) {
        const g = new THREE.BufferGeometry().setFromPoints(seg);
        pathGroup.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.9, fog: false })));
      }
      seg = [];
    };
    for (const pt of path) {
      if (pt.alt > -1) seg.push(base.clone().addScaledVector(dirVec(pt.az, pt.alt), R));
      else flush();
    }
    flush();
    // Stundenpunkte
    const dots = path.filter((pt) => pt.min % 60 === 0 && pt.alt > 0).map((pt) => base.clone().addScaledVector(dirVec(pt.az, pt.alt), R));
    if (dots.length) {
      const g = new THREE.BufferGeometry().setFromPoints(dots);
      pathGroup.add(new THREE.Points(g, new THREE.PointsMaterial({ color, size: 6, sizeAttenuation: false, fog: false })));
    }
  };
  addPath('sun', 0xffd23f);
  addPath('moon', 0xcfd8ff);

  const ball = (pos, color, size) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(size, 20, 14), new THREE.MeshBasicMaterial({ color, fog: false }));
    m.position.copy(pos);
    pathGroup.add(m);
  };
  if (sp.alt > -1) ball(base.clone().addScaledVector(dirVec(sp.az, sp.alt), R), 0xffd23f, area.size * 0.018);
  if (mp.alt > -1) ball(base.clone().addScaledVector(dirVec(mp.az, mp.alt), R), 0xe8edff, area.size * 0.012);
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
  if (!v) return;
  await ensureLoaded();
  resize();
  updatePin();
  updateSun();
  needsRender = true;
  startLoop();
}
