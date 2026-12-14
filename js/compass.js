// Kompass: Richtung, in die das Handy zeigt (Oberkante bzw. Rückseite), in Grad ab Norden.
// Funktioniert flach gehalten (Oberkante) wie aufrecht gehalten (Kamerarichtung).
import { settings } from './state.js';

const D2R = Math.PI / 180;
const listeners = new Set();
let attached = false;
let heading = null;
let iosOffset = null;
let calib = 0;
let calibRead = 0;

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
    // iOS: alpha ist relativ – über den Kompass auf Nord beziehen
    let off = 360 - e.webkitCompassHeading - e.alpha;
    off = (((off % 360) + 540) % 360) - 180;
    if (iosOffset == null) iosOffset = off;
    else iosOffset += ((((off - iosOffset + 540) % 360) - 180) * 0.05);
    alpha = e.alpha + iosOffset;
  } else if (e.type === 'deviceorientation' && !e.absolute && 'ondeviceorientationabsolute' in window) {
    return; // relative Werte ignorieren, wenn absolute verfügbar sind
  }
  const R = rotationMatrix(alpha, e.beta, e.gamma);
  // Bildschirm-oben in Gerätekoordinaten (berücksichtigt Quer-/Hochformat)
  const ang = ((screen.orientation && screen.orientation.angle) || window.orientation || 0) * D2R;
  const sx = Math.sin(ang);
  const sy = Math.cos(ang);
  // Weltrichtung von Bildschirm-oben und Rückseite; beide zeigen horizontal „vom Benutzer weg“
  const ux = R[0] * sx + R[1] * sy;
  const uy = R[3] * sx + R[4] * sy;
  const bx = -R[2];
  const by = -R[5];
  const vx = ux + bx;
  const vy = uy + by;
  if (Math.hypot(vx, vy) < 0.15) return;
  const now = performance.now();
  if (now - calibRead > 2000) {
    calib = +settings.get('calib', 0) || 0;
    calibRead = now;
  }
  const h = ((Math.atan2(vx, vy) / D2R + calib) % 360 + 360) % 360;
  if (heading == null) heading = h;
  else heading = (heading + ((((h - heading + 540) % 360) - 180) * 0.2) + 360) % 360;
  for (const fn of listeners) fn(heading);
}

function attach() {
  if (attached) return;
  attached = true;
  if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', onOrientation);
  window.addEventListener('deviceorientation', onOrientation);
}

function detach() {
  if (!attached) return;
  attached = false;
  window.removeEventListener('deviceorientationabsolute', onOrientation);
  window.removeEventListener('deviceorientation', onOrientation);
  heading = null;
}

// Muss aus einem Klick heraus aufgerufen werden (iOS fragt nach Erlaubnis).
export async function requestCompass() {
  const DOE = window.DeviceOrientationEvent;
  if (!DOE) return false;
  if (typeof DOE.requestPermission === 'function') {
    try {
      return (await DOE.requestPermission()) === 'granted';
    } catch (e) {
      return false;
    }
  }
  return true;
}

// Meldet die Kompassrichtung laufend an fn. Liefert eine Funktion zum Abmelden.
// onMissing wird aufgerufen, wenn nach 2,5 s kein Sensorwert kam.
export function watchHeading(fn, onMissing) {
  let got = false;
  const wrapped = (h) => {
    got = true;
    fn(h);
  };
  listeners.add(wrapped);
  attach();
  const timer = setTimeout(() => {
    if (!got && onMissing) onMissing();
  }, 2500);
  return () => {
    clearTimeout(timer);
    listeners.delete(wrapped);
    if (!listeners.size) detach();
  };
}
