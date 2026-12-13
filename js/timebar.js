// Zeitsteuerung: Datum, Uhrzeit-Schieberegler, Jetzt-Knopf.
import { state, subscribe, setDate, goLive } from './state.js';
import { sunPos, startOfDay, skyColor } from './astro.js';

const $ = (id) => document.getElementById(id);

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

function render() {
  const d = state.date;
  $('date-input').value = dateValue(d);
  $('time-range').value = minutesOfDay(d);
  $('time-label').textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  $('now-btn').classList.toggle('live', state.live);
  updateGradient();
}

export function initTimebar() {
  $('time-range').addEventListener('input', (e) => {
    setDate(withMinutes(state.date, +e.target.value));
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
