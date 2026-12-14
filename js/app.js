// Einstieg: Ansichten verdrahten, Tabs umschalten.
import { initTimebar } from './timebar.js';
import { initMap, mapVisible, mapHidden, locateGPS } from './mapview.js';
import { initCamera, cameraVisible } from './cameraview.js';
import { initTerrain, terrainVisible } from './terrainview.js';

let hasSavedLocation = false;
try {
  hasSavedLocation = !!localStorage.getItem('sl.location');
} catch (e) {
  /* ignorieren */
}

initTimebar();
initMap();
initCamera();
initTerrain();

const tabs = document.querySelectorAll('#tabs button');

function show(viewId) {
  tabs.forEach((b) => b.classList.toggle('active', b.dataset.view === viewId));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === viewId));
  cameraVisible(viewId === 'view-camera');
  terrainVisible(viewId === 'view-3d');
  if (viewId === 'view-map') mapVisible();
  else mapHidden();
  try {
    history.replaceState(null, '', '#' + viewId.replace('view-', ''));
  } catch (e) {
    /* ignorieren */
  }
}

tabs.forEach((b) => b.addEventListener('click', () => show(b.dataset.view)));

const initial = { '#kamera': 'view-camera', '#camera': 'view-camera', '#3d': 'view-3d' }[location.hash] || 'view-map';
show(initial);

// Beim ersten Start automatisch den eigenen Standort verwenden
if (!hasSavedLocation) locateGPS(false);

// Offline-Fähigkeit / installierbar als App
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
