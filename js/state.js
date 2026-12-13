// Gemeinsamer Zustand aller Ansichten: Ort und simulierte Zeit.

const listeners = new Set();

function load(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  } catch (e) {
    return fallback;
  }
}

function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    /* Speicher nicht verfügbar – egal */
  }
}

export const state = {
  location: load('sl.location', { lat: 47.3769, lng: 8.5417, name: 'Zürich' }),
  date: new Date(),
  live: true,
};

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit(what) {
  for (const fn of listeners) {
    try {
      fn(what);
    } catch (e) {
      console.error(e);
    }
  }
}

export function setLocation(lat, lng, name) {
  state.location = {
    lat: Math.max(-89.9, Math.min(89.9, lat)),
    lng: ((((lng + 180) % 360) + 360) % 360) - 180,
    name: name || `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
  };
  save('sl.location', state.location);
  emit('location');
}

export function setDate(date, live = false) {
  state.date = new Date(date.getTime());
  state.live = live;
  emit('time');
}

export function goLive() {
  setDate(new Date(), true);
}

// Im Live-Modus läuft die Zeit mit.
setInterval(() => {
  if (state.live) setDate(new Date(), true);
}, 20000);

export const settings = {
  get(key, fallback) {
    return load('sl.set.' + key, fallback);
  },
  set(key, value) {
    save('sl.set.' + key, value);
  },
};
