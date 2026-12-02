import { CLOCK_FILL, CLOCK_PAD, MS, UNIT } from "./constants.js";
import { TEXT } from "./text.js";

const pad = (n) => String(n).padStart(CLOCK_PAD, CLOCK_FILL);

const PART_KEYS = { year: "year", month: "month", day: "day", hour: "hour", minute: "minute" };
const FORMATS = new Map();

function formatOf(zone) {
  if (!FORMATS.has(zone)) {
    try { FORMATS.set(zone, new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" })); } catch { FORMATS.set(zone, null); }
  }
  return FORMATS.get(zone);
}

function localParts(ms) {
  const d = new Date(ms);
  return { year: d.getFullYear(), month: d.getMonth(), day: d.getDate(), hour: d.getHours(), minute: d.getMinutes(), weekday: d.getDay() };
}

function partsOf(ms, zone) {
  try {
    const format = zone ? formatOf(zone) : null;
    if (!format) return localParts(ms);
    const got = Object.fromEntries(format.formatToParts(new Date(ms)).filter((p) => PART_KEYS[p.type]).map((p) => [p.type, Number(p.value)]));
    return { ...got, month: got.month - 1, weekday: new Date(Date.UTC(got.year, got.month - 1, got.day)).getUTCDay() };
  } catch {
    return localParts(ms);
  }
}

export const clock = (ms, zone) => { const p = partsOf(ms, zone); return `${pad(p.hour)}:${pad(p.minute)}`; };
export const day = (ms, zone) => { const p = partsOf(ms, zone); return `${TEXT.months[p.month]} ${p.day}`; };
export const weekday = (ms, zone) => TEXT.weekdays[partsOf(ms, zone).weekday];
export const hourOf = (ms, zone) => partsOf(ms, zone).hour;
export const minuteOf = (ms, zone) => partsOf(ms, zone).minute;

export function ago(ms) {
  const min = Math.max(0, ms) / MS.minute;
  if (min < 1) return TEXT.agoNow;
  if (Math.round(min) < UNIT.minHour) return TEXT.agoMin(Math.round(min));
  if (Math.round(min / UNIT.minHour) < UNIT.hourDay) return TEXT.agoHour(Math.round(min / UNIT.minHour));
  return TEXT.agoDay(Math.round(min / UNIT.minDay));
}

export const minutes = (ms) => Math.max(0, Math.round(ms / MS.minute));

export function duration(ms) {
  const s = Math.max(0, Math.round(ms / MS.second));
  if (s < UNIT.secMin) return `${s} s`;
  if (Math.round(s / UNIT.secMin) < UNIT.minHour) return `${Math.round(s / UNIT.secMin)} min`;
  if (Math.round(s / UNIT.secHour) < UNIT.hourDay) return `${Math.round(s / UNIT.secHour)} h`;
  return `${Math.round(s / UNIT.secDay)} d`;
}

export function sizeOf(n) {
  if (n >= UNIT.million) return `${+(n / UNIT.million).toFixed(1)}M`;
  if (n >= UNIT.thousand && Math.round(n / UNIT.thousand) >= UNIT.thousand) return "1M";
  return n >= UNIT.thousand ? `${Math.round(n / UNIT.thousand)}k` : `${n}`;
}

export const percentOf = (part, whole) => (whole > 0 ? Math.round((part / whole) * UNIT.percent) : null);
