import { shared } from "herdr";
import { MOD, PRESETS, RESIZE, SHARED, WINDOW, WINDOW_MIN } from "./constants.js";

const isPx = (n) => Number.isFinite(n) && n > 1;
const isShare = (n) => Number.isFinite(n) && n >= RESIZE.shareMin && n <= 1;
const axis = (n, min) => (isPx(n) ? Math.max(min, Math.round(n)) : isShare(n) ? n : null);
const same = (a, b) => a.width === b.width && a.height === b.height;
const area = (s) => (isPx(s.width) ? s.width * s.height : Infinity);
const between = (n, low, high) => Math.min(Math.max(n, low), high);

export function storedSize() {
  const raw = shared(SHARED.size);
  const width = axis(raw?.width, WINDOW_MIN.width);
  const height = axis(raw?.height, WINDOW_MIN.height);
  return width === null || height === null ? null : { width, height };
}

export const sizeOf = () => storedSize() ?? { width: WINDOW.width, height: WINDOW.height };

export const windowSpec = (props) => ({ mod: MOD, ...WINDOW, ...sizeOf(), keep: true, props });

export function requestedOf(measured) {
  const stored = storedSize();
  if (!stored) return { width: WINDOW.width, height: WINDOW.height };
  return isPx(stored.width) && isPx(stored.height) ? stored : measured;
}

export function stepPreset(current, measured, dir) {
  const at = PRESETS.findIndex((p) => same(p, current));
  if (at >= 0) return PRESETS[between(at + dir, 0, PRESETS.length - 1)];
  const now = measured ? measured.width * measured.height : 0;
  return dir > 0 ? PRESETS.find((p) => area(p) > now) ?? PRESETS.at(-1) : PRESETS.findLast((p) => area(p) < now) ?? PRESETS[0];
}

export function sizeFromDrag(o) {
  const k = o.measured.width && o.from.width ? between(o.measured.width / o.from.width, RESIZE.zoomMin, RESIZE.zoomMax) : 1;
  const x = o.bounds.x + o.bounds.width - o.measured.width;
  const y = o.bounds.y + o.bounds.height - o.measured.height;
  const room = (edge, origin, min) => (edge ? Math.max(min, Math.floor((edge - origin) / k)) : Infinity);
  const width = Math.min(Math.round(o.from.width + (o.pointer.x - o.press.x) / k), room(o.app?.width, x, WINDOW_MIN.width));
  const height = Math.min(Math.round(o.from.height + (o.pointer.y - o.press.y) / k), room(o.app?.height, y, WINDOW_MIN.height));
  return { width: Math.max(WINDOW_MIN.width, width), height: Math.max(WINDOW_MIN.height, height), k, x, y };
}
