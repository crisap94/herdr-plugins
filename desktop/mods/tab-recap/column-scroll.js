import { SIZE } from "./metrics.js";

const TOLERANCE = 0.5;

function firstVisible(keys, heights, offset) {
  if (offset <= SIZE.gapMd) return null;
  let top = SIZE.gapMd;
  for (const key of keys) {
    const height = heights.get(key);
    if (height === undefined) return null;
    if (top + height > offset) return { key, inset: offset - top };
    top += height;
  }
  return null;
}

function positionOf(keys, heights, anchor) {
  let top = SIZE.gapMd;
  for (const key of keys) {
    const height = heights.get(key);
    if (height === undefined) return null;
    if (key === anchor.key) return top + Math.min(anchor.inset, Math.max(0, height - TOLERANCE));
    top += height;
  }
  return null;
}

export class ColumnScroll {
  constructor(handle) {
    this.handle = handle;
    this.tab = null;
    this.keys = [];
    this.heights = new Map();
    this.anchor = null;
    this.marker = null;
    this.beforeLayout = null;
  }

  offset() {
    return this.handle.offset?.().y ?? 0;
  }

  measure(tab, key, height, cx) {
    if (tab !== this.tab || !this.keys.includes(key) || this.heights.get(key) === height) return;
    const offset = this.offset();
    if (!this.marker && !this.anchor) {
      const maximum = this.handle.content_size?.().height - this.handle.viewport_size?.().height;
      const clamped = offset + TOLERANCE < this.beforeLayout?.offset && offset + TOLERANCE >= maximum;
      this.anchor = clamped ? this.beforeLayout.anchor : firstVisible(this.keys, this.heights, offset);
    }
    this.heights.set(key, height);
    const y = this.anchor && positionOf(this.keys, this.heights, this.anchor);
    if (y !== null && Math.abs(y - offset) > TOLERANCE) cx.notify();
  }

  layout(tab, keys) {
    const offset = this.offset();
    if (tab !== this.tab) {
      this.tab = tab;
      this.keys = keys;
      this.heights.clear();
      this.anchor = null;
      this.marker = null;
      this.beforeLayout = null;
      if (offset > TOLERANCE) this.marker = { y: 0, from: offset, height: 0 };
      return this.renderMarker();
    }
    if (this.marker && Math.abs(this.marker.from - offset) > TOLERANCE) this.marker = null;
    this.beforeLayout = { offset, anchor: firstVisible(this.keys, this.heights, offset) };
    if (!this.marker && !this.anchor) this.anchor = this.beforeLayout.anchor;
    this.heights = new Map(keys.flatMap((key) => this.heights.has(key) ? [[key, this.heights.get(key)]] : []));
    this.keys = keys;
    if (!this.anchor) return this.renderMarker();
    if (!keys.includes(this.anchor.key)) this.anchor = null;
    const y = this.anchor && positionOf(keys, this.heights, this.anchor);
    if (y !== null) {
      this.anchor = null;
      if (Math.abs(y - offset) > TOLERANCE) this.scrollTo(y, offset);
    }
    return this.renderMarker();
  }

  scrollTo(y, offset) {
    const height = this.handle.viewport_size?.().height ?? 0;
    this.marker = { y, from: offset, height };
  }

  renderMarker() {
    if (this.marker) this.handle.scroll_to_item(this.keys.length);
    return this.marker;
  }

  reveal(index) {
    this.anchor = null;
    this.marker = null;
    this.handle.scroll_to_item(index);
  }

  release() {
    this.handle.release();
  }
}
