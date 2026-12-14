// Zeitsteuerung: Datum, Uhrzeit-Schieberegler, Jahres-Schieberegler, Jetzt-Knopf.
import { state, subscribe, setDate, goLive } from './state.js';
import { sunPos, startOfDay, skyColor, dayTimes } from './astro.js';

const $ = (id) => document.getElementById(id);
const MONTHS = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

function pad(n) {
  return String(n).padStart(2, '0');
}

function dateValue(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function minutesOfDay(d) {
  return d.getHours() * 60 + d.getMinutes();
}

function withMinutes(day, min) {
  const d = startOfDay(day);
  d.setMinutes(min);
  return d;
}

function daysInYear(y) {
  return new Date(y, 1, 29).getMonth() === 1 ? 366 : 365;
}

function dayOfYear(d) {
  return Math.round((startOfDay(d) - new Date(d.getFullYear(), 0, 1)) / 86400000);
}

// Tag im Jahr setzen, Uhrzeit beibehalten
function withDayOfYear(d, idx) {
  const n = new Date(d.getFullYear(), 0, 1 + idx);
  n.setHours(d.getHours(), d.getMinutes(), d.getSeconds(), 0);
  return n;
}

// Schieberegler-Eingaben höchstens einmal pro Bild anwenden (flüssiges Scrollen).
// Je Regler wird nur die letzte Eingabe behalten; verschiedene Regler gehen nicht verloren.
const pending = new Map();
let rafId = 0;
function schedule(key, fn) {
  pending.set(key, fn);
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    const fns = [...pending.values()];
    pending.clear();
    fns.forEach((f) => f());
  });
}

// Farbverlauf Tagesregler: Himmel nach Sonnenhöhe
let gradientKey = '';
function updateGradient() {
  const { lat, lng } = state.location;
  const key = `${dateValue(state.date)}|${lat.toFixed(3)}|${lng.toFixed(3)}`;
  if (key === gradientKey) return;
  gradientKey = key;
  const stops = [];
  for (let m = 0; m <= 1440; m += 10) {
    const p = sunPos(withMinutes(state.date, m), lat, lng);
    stops.push(`${skyColor(p.alt)} ${((m / 1440) * 100).toFixed(2)}%`);
  }
  $('time-range').style.background = `linear-gradient(to right, ${stops.join(',')})`;
}

// Farbverlauf Jahresregler: Tageslänge (dunkel = kurz, gelb = lang)
function dayLengthColor(h) {
  const stops = [
    [0, [10, 14, 30]],
    [6, [28, 42, 90]],
    [9, [47, 79, 159]],
    [12, [74, 144, 217]],
    [15, [224, 160, 64]],
    [18, [255, 210, 63]],
    [24, [255, 240, 170]],
  ];
  for (let i = 1; i < stops.length; i++) {
    if (h <= stops[i][0]) {
      const [h0, c0] = stops[i - 1];
      const [h1, c1] = stops[i];
      const t = (h - h0) / (h1 - h0);
      return `rgb(${c0.map((v, k) => Math.round(v + (c1[k] - v) * t)).join(',')})`;
    }
  }
  return 'rgb(255,240,170)';
}

let yearKey = '';
function updateYear() {
  const { lat, lng } = state.location;
  const y = state.date.getFullYear();
  const n = daysInYear(y);
  const key = `${y}|${lat.toFixed(2)}|${lng.toFixed(2)}`;
  if (key !== yearKey) {
    yearKey = key;
    $('year-range').max = n - 1;
    const stops = [];
    for (let i = 0; i < n; i += 3) {
      const t = dayTimes(new Date(y, 0, 1 + i, 12), lat, lng);
      const h = t.dayLength != null ? t.dayLength / 3600000 : t.polar === 'day' ? 24 : 0;
      stops.push(`${dayLengthColor(h)} ${((i / (n - 1)) * 100).toFixed(2)}%`);
    }
    $('year-range').style.background = `linear-gradient(to right, ${stops.join(',')})`;
    // Monatsbeschriftung, Breite nach Anzahl Tage
    const months = $('year-months');
    months.innerHTML = '';
    for (let m = 0; m < 12; m++) {
      const len = new Date(y, m + 1, 0).getDate();
      const span = document.createElement('span');
      span.textContent = MONTHS[m];
      span.style.width = `${(len / n) * 100}%`;
      months.appendChild(span);
    }
  }
  $('year-range').value = dayOfYear(state.date);
  const cur = state.date.getMonth();
  [...$('year-months').children].forEach((s, i) => s.classList.toggle('mark', i === cur));
}

function render() {
  const d = state.date;
  $('date-input').value = dateValue(d);
  $('time-range').value = minutesOfDay(d);
  $('time-label').textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  $('now-btn').classList.toggle('live', state.live);
  updateGradient();
  updateYear();
}

export function initTimebar() {
  $('time-range').addEventListener('input', (e) => {
    const v = +e.target.value;
    schedule('time', () => setDate(withMinutes(state.date, v)));
  });
  $('year-range').addEventListener('input', (e) => {
    const v = +e.target.value;
    schedule('year', () => setDate(withDayOfYear(state.date, v)));
  });
  $('date-input').addEventListener('change', (e) => {
    const v = e.target.value;
    if (!v) return;
    const [y, m, dd] = v.split('-').map(Number);
    const d = new Date(state.date.getTime());
    d.setFullYear(y, m - 1, dd);
    setDate(d);
  });
  const shiftDay = (n) => {
    const d = new Date(state.date.getTime());
    d.setDate(d.getDate() + n);
    setDate(d);
  };
  $('day-prev').addEventListener('click', () => shiftDay(-1));
  $('day-next').addEventListener('click', () => shiftDay(1));
  $('now-btn').addEventListener('click', goLive);
  subscribe(render);
  render();
}
