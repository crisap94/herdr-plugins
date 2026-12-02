import { div } from "gpui-kit";
import { shared } from "herdr";
import { INTERVAL, RESIZE, SHARED } from "../constants.js";
import { SIZE } from "../metrics.js";
import { TEXT } from "../text.js";
import { tint, tokens } from "../theme.js";
import { sizeFromDrag } from "../window-size.js";
import { closeSelf, reopen, resetSize } from "./resize.js";

const PRESS = { x: 0, y: 0 };
const BUTTONS = ["left", "right", "middle"];

export default class Catcher {
  init(p, cx) {
    this.p = p ?? {};
    this.pointer = this.p.press ?? PRESS;
    this.app = null;
    this.done = false;
    this.edge = JSON.stringify(shared(SHARED.resizeEnd) ?? null);
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(INTERVAL.catcher, () => this.cancel());
    cx.timer.every(INTERVAL.catchPoll, () => this.poll());
  }

  close() {
    this.done = true;
  }

  target() {
    const { p } = this;
    const press = p.press ?? PRESS;
    const bounds = p.bounds ?? { x: press.x - RESIZE.grip / 2, y: press.y - RESIZE.grip / 2, width: RESIZE.grip, height: RESIZE.grip };
    return sizeFromDrag({ from: p.from, measured: p.measured, press, pointer: this.pointer, app: this.app, bounds });
  }

  poll() {
    if (this.done) return;
    const end = shared(SHARED.resizeEnd);
    if (end && JSON.stringify(end) !== this.edge) this.finish({ x: end.x, y: end.y });
  }

  stop() {
    this.done = true;
    try { closeSelf(); } catch { this.done = true; }
  }

  cancel() {
    if (!this.done) this.stop();
  }

  finish(at) {
    if (this.done) return;
    this.pointer = at;
    const press = this.p.press ?? PRESS;
    const moved = Math.max(Math.abs(at.x - press.x), Math.abs(at.y - press.y)) > RESIZE.slop;
    if (!moved) { this.stop(); return; }
    const size = this.target();
    reopen(this.p.owner, { width: size.width, height: size.height }, this.p.restore);
    this.stop();
  }

  press(e, cx) {
    cx.stop_propagation();
    if (this.done) return;
    if (e.click_count >= 2) {
      this.done = true;
      resetSize(this.p.owner, this.p.restore);
      this.stop();
    } else this.finish(e.position);
  }

  render() {
    const t = tokens();
    const s = this.target();
    const root = div().id("resize-catcher").size_full().bg(tint(t.bg, "01")).cursor_nwse_resize().track_focus(this.handle)
      .on_size_change((size) => { this.app = size; })
      .on_mouse_move((e, c) => { this.pointer = e.position; c.notify(); })
      .on_mouse_up("left", (e) => this.finish(e.position))
      .on_key_down((e, c) => { if (e.key === "escape") { c.stop_propagation(); this.cancel(); } });
    return BUTTONS.reduce((el, b) => el.on_mouse_down(b, (e, c) => this.press(e, c)), root)
      .child(div().id("resize-outline").absolute().left(s.x).top(s.y).w(s.width * s.k).h(s.height * s.k).rounded(SIZE.radius)
        .border(RESIZE.outline).border_color(t.accent).bg(tint(t.accent, "1a"))
        .child(div().absolute().right(SIZE.gap).bottom(SIZE.gap).px(SIZE.padSm).py(SIZE.gapSm).rounded(SIZE.radiusSm).bg(t.accent).text_color(t.onAccent)
          .text_size(SIZE.text).child(TEXT.sizeLabel(s.width, s.height))));
  }
}
