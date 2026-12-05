import { InputState } from "gpui-base";
import { closeOverlay, openOverlay, props, setShared, shared } from "herdr";
import { ACTION, CONTROL, FIELD_STATE, INTERVAL, MODE, MOD, REFRESH_ALL_MAX, ROLES, SCENES, SETTINGS_FAIL, SETTINGS_STATE, SHARED, STATUS, VIEWS } from "../constants.js";
import { clearMarker, jumpToLane, refreshAll, refreshTab, restartDaemon, safe, touchMarker } from "../commands.js";
import { visible } from "../derive.js";
import { listIndex } from "./fleet.js";
import { keyAction, keyName } from "../keys.js";
import { systemLang } from "../env.js";
import { currentLang, setLang } from "../lang.js";
import { keepSettings, keptSettings, languageOf, readSettings, saveSettings } from "../settings.js";
import { controlOf, KNOWN_IDS } from "../settings-model.js";
import { TEXT } from "../text.js";
import { tabRows } from "../model.js";
import { lastSeen, markSeen } from "../seen.js";
import { SIZE } from "../metrics.js";
import { stepSize } from "./resize.js";

export class WindowActions {
  rows() {
    return tabRows(this.store.rows, (tab) => { const entry = this.store.docOf(tab); return entry.state === "ok" ? entry.doc.tasks : null; });
  }

  order() {
    return visible(this.rows(), new Set(), "");
  }

  open(tab, cx) {
    const left = this.leave();
    this.sel = tab;
    this.scene = SCENES.brief;
    this.view = VIEWS[0];
    this.seenAt = lastSeen(tab, Date.now());
    this.bin = -1;
    this.hoverBin = null;
    this.openDecs.clear();
    this.needsAll = false;
    this.store.track(tab, cx);
    left.then(() => touchMarker(tab));
    cx.notify();
  }

  release() {
    if (this.scene === SCENES.settings && this.activeField) this.commit(this.activeField, this.acx);
    this.typing = false;
    this.activeField = null;
    this.qFocus = false;
    this.tqFocus = false;
    this.handle.focus();
  }

  snapshot() {
    return { scene: this.scene, sel: this.sel, view: this.view, filter: [...this.filter], tlSec: [...this.tlSec], openDecs: [...this.openDecs], q: this.qState.value(), tq: this.tqState.value() };
  }

  restoreFields(r) {
    const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);
    this.filter = new Set(list(r.filter));
    this.tlSec = new Set(list(r.tlSec));
    for (const [key, state] of [["q", this.qState], ["tq", this.tqState]]) {
      const value = typeof r[key] === "string" ? r[key] : "";
      state.set_value(value);
      this[key] = value.toLowerCase();
    }
  }

  restoreView(r) {
    if (VIEWS.includes(r.view)) this.view = r.view;
    this.openDecs = new Set(Array.isArray(r.openDecs) ? r.openDecs.filter((x) => typeof x === "string") : []);
  }

  leave() {
    this.release();
    this.closePopup();
    this.needDone.reset();
    if (this.scene !== SCENES.brief || !this.sel) return Promise.resolve();
    markSeen(this.sel, Date.now());
    this.store.tracked = null;
    return clearMarker(this.sel);
  }

  back(cx) {
    this.leave();
    this.scene = SCENES.fleet;
    cx.notify();
  }

  escape(cx) {
    if (this.scene === SCENES.brief) this.back(cx);
    else if (props()?.overlay) closeOverlay(props().overlay);
  }

  move(d, cx) {
    const fleet = this.scene === SCENES.fleet;
    const list = fleet ? visible(this.rows(), this.filter, this.q) : this.order();
    const next = list[list.findIndex((r) => r.id === this.sel) + d];
    if (!next) return;
    if (!fleet) { this.open(next.id, cx); return; }
    this.sel = next.id;
    this.scroll.scroll_to_item(listIndex(list, next.id));
    cx.notify();
  }

  refresh(cx, all) {
    this.refreshUntil = Date.now() + INTERVAL.refreshMax;
    const tabs = all ? this.rows().filter((r) => r.status !== STATUS.idle).map((r) => r.id).filter(safe).slice(0, REFRESH_ALL_MAX) : [this.sel];
    refreshAll(tabs).then(() => this.acx.notify());
    cx.timer.after(INTERVAL.refreshMax, (c) => c.notify());
    cx.notify();
  }

  restart(cx) {
    this.restarting = true;
    cx.notify();
    restartDaemon().then((ok) => { this.restarting = false; this.store.daemon = ok ? "running" : "down"; this.store.reload(this.acx); });
  }

  closePopup() {
    if (!this.popupId) return;
    try { closeOverlay(this.popupId); } catch { this.popupId = null; }
    this.popupId = null;
    setShared(SHARED.popup, null);
  }

  toggleLane(i, bounds, cx) {
    const wasOpen = shared(SHARED.popup)?.lane === i;
    this.closePopup();
    const lane = this.model?.lanes[i];
    if (wasOpen || !lane) { cx.notify(); return; }
    const at = bounds ? { x: bounds.x, y: bounds.y + bounds.height + SIZE.popGap } : "pointer";
    const pct = lane.contextPercent;
    this.popupId = openOverlay({ mod: MOD, kind: "popup", at, width: SIZE.popW, height: SIZE.popHeight,
      props: { role: ROLES.compact, name: lane.name, pct, window: lane.window, hint: this.hint, tab: this.sel, terminal: lane.terminal, api: this.store.mode === MODE.api,
        lanes: this.model.lanes.map((l) => ({ terminal: l.terminal, name: l.name, status: l.status })) } });
    setShared(SHARED.popup, { lane: i });
  }

  openSettings(cx) {
    this.leave();
    this.scene = SCENES.settings;
    this.settings.marks.clear();
    this.settings.open = null;
    this.settings.others.clear();
    this.ensureFields();
    if (!this.settings.body) { const kept = keptSettings(); if (kept) this.takeBody(kept); }
    cx.notify();
    this.loadSettings(cx);
  }

  async loadSettings(cx) {
    const s = this.settings;
    s.state = s.body ? SETTINGS_STATE.refreshing : SETTINGS_STATE.loading;
    s.failure = null;
    cx.notify();
    const ticket = this.ticket();
    const out = await readSettings();
    if (ticket < s.shown) return;
    if (out.body) this.takeBody(out.body, ticket);
    else { s.state = SETTINGS_STATE.failed; s.failure = out.failure; }
    cx.notify();
  }

  ticket() {
    this.settings.issued += 1;
    return this.settings.issued;
  }

  takeBody(body, ticket = this.settings.shown) {
    if (ticket < this.settings.shown) return;
    this.settings.shown = ticket;
    this.settings.body = body;
    this.settings.state = SETTINGS_STATE.ready;
    this.settings.failure = null;
    keepSettings(body);
    this.ensureFields();
    this.syncFields();
  }

  makeField(id, value) {
    const state = InputState.new({ placeholder: TEXT.textPlaceholder, value });
    state.on("focus", (_e, cx) => { this.typing = true; this.activeField = id; cx.notify(); });
    state.on("blur", (_e, cx) => {
      if (this.activeField === id) { this.activeField = null; this.typing = false; }
      this.commit(id, cx);
      cx.notify();
    });
    state.on("submit", (_e, cx) => { this.commit(id, cx); this.handle.focus(); });
    return state;
  }

  ensureFields() {
    const ids = [...KNOWN_IDS, ...(this.settings.body?.settings ?? []).map((s) => s.id)];
    for (const id of ids) {
      if (this.fields.has(id)) continue;
      try { this.fields.set(id, this.makeField(id, "")); } catch { break; }
    }
  }

  rebuildFields() {
    for (const [id, old] of [...this.fields]) {
      try { this.fields.set(id, this.makeField(id, old.value())); } catch { break; }
    }
    this.syncFields();
  }

  pickOpen(id, open, cx) {
    this.settings.open = open ? id : this.settings.open === id ? null : this.settings.open;
    cx.notify();
  }

  other(id, cx) {
    this.settings.open = null;
    this.settings.others.add(id);
    const state = this.fields.get(id);
    const setting = this.settings.body?.settings.find((s) => s.id === id);
    if (state && setting) state.set_value(setting.value);
    try { state?.focus(); } catch { this.handle.focus(); }
    cx.notify();
  }

  syncFields() {
    for (const s of this.settings.body?.settings ?? []) {
      const state = this.fields.get(s.id);
      const typed = controlOf(s) === CONTROL.text || controlOf(s) === CONTROL.number || Boolean(s.other);
      if (state && typed && this.activeField !== s.id && state.value() !== s.value) state.set_value(s.value);
    }
  }

  commit(id, cx) {
    const setting = this.settings.body?.settings.find((s) => s.id === id);
    const state = this.fields.get(id);
    if (!setting || !state || setting.locked || this.scene !== SCENES.settings) return;
    const value = state.value().trim();
    if (value !== setting.value) this.save(id, value, cx);
  }

  mark(id, phase, value, reason, cx) {
    const s = this.settings;
    s.stamp += 1;
    const stamp = s.stamp;
    s.marks.set(id, { phase, value, reason, stamp });
    cx.notify();
    if (phase !== FIELD_STATE.saved) return;
    cx.timer.after(INTERVAL.saved, (c) => { if (s.marks.get(id)?.stamp === stamp) { s.marks.delete(id); c.notify(); } });
  }

  verdict(id, value, before, out) {
    if (!out.body) return [FIELD_STATE.error, out.failure === SETTINGS_FAIL.down ? TEXT.failDown : TEXT.failCommand];
    const refused = out.body.rejected?.find((r) => r?.id === id);
    if (refused) return [FIELD_STATE.rejected, TEXT.rejectedWhy[refused.why] ?? TEXT.saveInvalid];
    const kept = out.body.settings.find((x) => x.id === id)?.value;
    if (kept === before && value !== before) return [FIELD_STATE.rejected, TEXT.saveInvalid];
    return [FIELD_STATE.saved, null];
  }

  async save(id, value, cx) {
    const s = this.settings;
    const before = s.body?.settings.find((x) => x.id === id)?.value;
    s.inflight += 1;
    this.mark(id, FIELD_STATE.saving, value, null, cx);
    const stamp = s.stamp;
    const ticket = this.ticket();
    const out = await saveSettings([[id, value]]);
    s.inflight -= 1;
    if (out.body) this.takeBody(out.body, ticket);
    else this.restoreField(id);
    const [phase, reason] = this.verdict(id, value, before, out);
    if (s.marks.get(id)?.stamp === stamp) this.mark(id, phase, value, reason, cx);
    if (phase === FIELD_STATE.saved && id === "locale") await this.applyLanguage(out.body, cx);
    cx.notify();
  }

  restoreField(id) {
    const stored = this.settings.body?.settings.find((s) => s.id === id)?.value;
    if (stored !== undefined) this.fields.get(id)?.set_value(stored);
  }

  async applyLanguage(body, cx) {
    const next = languageOf(body, await systemLang());
    if (next === currentLang()) return;
    setLang(next);
    this.onLanguage(cx);
  }

  settingsKey(e, cx) {
    const key = keyName(e);
    if (key === "escape") {
      if (this.typing) { this.typing = false; this.activeField = null; this.handle.focus(); cx.stop_propagation(); cx.notify(); } else this.back(cx);
    } else if (key === "enter" && this.typing && this.activeField) {
      this.commit(this.activeField, cx);
      this.handle.focus();
    }
  }

  onKey(e, cx) {
    if (this.scene === SCENES.settings) { this.settingsKey(e, cx); return; }
    const hit = keyAction(e, this.typing);
    if (!hit) { if (this.typing && e.key === "escape") { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); } return; }
    const brief = this.scene === SCENES.brief;
    if (hit.action === ACTION.down) this.move(1, cx);
    else if (hit.action === ACTION.up) this.move(-1, cx);
    else if (hit.action === ACTION.open) this.openSelected(cx);
    else if (hit.action === ACTION.search) (brief ? this.tqState : this.qState).focus();
    else if (hit.action === ACTION.view && this.sel) { if (!brief) this.open(this.sel, cx); this.view = VIEWS[hit.arg]; this.bin = -1; this.hoverBin = null; cx.notify(); }
    else if (hit.action === ACTION.compact && brief) this.compactKey(cx);
    else if (hit.action === ACTION.refresh) this.refresh(cx, !brief);
    else if (hit.action === ACTION.back) this.escape(cx);
    else if (hit.action === ACTION.smaller) stepSize(this, -1);
    else if (hit.action === ACTION.bigger) stepSize(this, 1);
    else if (hit.action === ACTION.resetSize) stepSize(this, 0);
  }

  openSelected(cx) {
    if (this.scene !== SCENES.fleet) return;
    if (this.typing) { this.typing = false; this.handle.focus(); }
    const list = visible(this.rows(), this.filter, this.q);
    const target = list.find((r) => r.id === this.sel) ?? list[0];
    if (target) this.open(target.id, cx);
  }

  compactKey(cx) {
    const lanes = this.model?.lanes ?? [];
    const hinted = lanes.findIndex((l) => l.contextPercent !== null && l.contextPercent >= this.hint);
    this.view = VIEWS[0];
    if (lanes.length) this.toggleLane(hinted < 0 ? 0 : hinted, null, cx);
  }

  jump(terminal) {
    jumpToLane(this.sel, terminal);
  }
}
