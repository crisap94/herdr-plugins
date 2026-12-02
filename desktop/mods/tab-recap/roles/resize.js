import { div } from "gpui-kit";
import { closeOverlay, openOverlay, props, setShared } from "herdr";
import { MOD, RESIZE, ROLES, SCENES, SHARED, WINDOW } from "../constants.js";
import { SIZE } from "../metrics.js";
import { TEXT } from "../text.js";
import { requestedOf, sizeOf, stepPreset, storedSize, windowSpec } from "../window-size.js";

let releases = 0;

export function reopen(owner, size, restore) {
  setShared(SHARED.size, size);
  setShared(SHARED.handoff, owner ?? null);
  const brief = restore.scene === SCENES.brief && restore.sel;
  openOverlay(windowSpec(brief ? { role: ROLES.brief, tab: restore.sel, restore } : { role: ROLES.fleet, restore }));
}

export const resetSize = (owner, restore) => reopen(owner, null, restore);

export function stepSize(w, dir) {
  if (!dir) { if (storedSize()) resetSize(props()?.overlay, w.snapshot()); return; }
  const next = stepPreset(sizeOf(), w.size, dir);
  const now = sizeOf();
  if (next.width !== now.width || next.height !== now.height) reopen(props()?.overlay, next, w.snapshot());
}

export function gripDown(w, e, cx) {
  cx.stop_propagation();
  if (e.click_count === 2) { resetSize(props()?.overlay, w.snapshot()); return; }
  w.resizing = true;
  const measured = w.size ?? { width: WINDOW.width, height: WINDOW.height };
  openOverlay({ mod: MOD, kind: "window", frame: "none", width: 1, height: 1, at: { x: 0, y: 0 },
    props: { role: ROLES.resize, press: e.position, bounds: e.bounds ?? null, from: requestedOf(measured), measured, restore: w.snapshot(), owner: props()?.overlay ?? null } });
}

export function released(w, e) {
  if (!w.resizing) return;
  w.resizing = false;
  releases += 1;
  setShared(SHARED.resizeEnd, { x: e.position.x, y: e.position.y, n: releases });
}

export const grip = (w, t) => div().id("resize-grip").absolute().right(0).bottom(0).size(RESIZE.grip).flex().items_center().justify_center().cursor_nwse_resize()
  .text_size(SIZE.gripGlyph).text_color(t.dim).tooltip(TEXT.resizeTip).on_mouse_down("left", (e, cx) => gripDown(w, e, cx)).child("◢");

export const closeSelf = () => {
  const id = props()?.overlay;
  if (id) closeOverlay(id);
};
