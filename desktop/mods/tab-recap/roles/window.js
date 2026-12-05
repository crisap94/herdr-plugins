import { InputState, ScrollHandle, v_flex } from "gpui-base";
import { props, setShared, shared } from "herdr";
import { INTERVAL, MODE, RESIZE, ROLES, SCENES, SETTINGS_STATE, SHARED, STATUS, VIEWS, WINDOW, WRITING } from "../constants.js";
import { clearMarker, touchMarker } from "../commands.js";
import { hintOf } from "../derive.js";
import { briefOf } from "../brief-model.js";
import { Store } from "../store.js";
import { tokens } from "../theme.js";
import { SIZE } from "../metrics.js";
import { TEXT } from "../text.js";
import { markSeen } from "../seen.js";
import { brief } from "../views/brief.js";
import { session } from "../views/session.js";
import { story } from "../views/story.js";
import { timeline } from "../views/timeline.js";
import { daemonNotice, notice } from "./notice.js";
import { briefBar, fleetBar, footer, settingsBar } from "./chrome.js";
import { settingsView } from "../views/settings.js";
import { fleetView } from "./fleet.js";
import { NeedDone } from "./need-done.js";
import { WindowActions } from "./window-actions.js";
import { grip, released } from "./resize.js";

const VIEW_PINNED = "timeline";
const VIEW_FN = { brief, story, timeline, session };

export default class Window extends WindowActions {
  init(p, cx) {
    this.store = new Store();
    this.needDone = new NeedDone(this);
    this.scene = SCENES.fleet;
    this.sel = null;
    this.view = VIEWS[0];
    this.filter = new Set();
    this.tlSec = new Set();
    this.openDecs = new Set();
    this.needsAll = false;
    this.q = "";
    this.tq = "";
    this.bin = -1;
    this.hoverBin = null;
    this.typing = false;
    this.qFocus = false;
    this.tqFocus = false;
    this.refreshUntil = 0;
    this.settings = { state: SETTINGS_STATE.loading, failure: null, body: null, inflight: 0, stamp: 0, issued: 0, shown: 0, marks: new Map(), open: null, others: new Set() };
    this.fields = new Map();
    this.activeField = null;
    this.restarting = false;
    this.seenAt = 0;
    this.size = null;
    this.resizing = false;
    this.acx = cx;
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.makeFields();
    if (p?.overlay) setShared(SHARED.window, p.overlay);
    this.store.start(cx, null, INTERVAL.poll).then(() => this.arrive(p, cx));
    cx.timer.after(INTERVAL.focus, () => this.handle.focus());
    cx.timer.every(INTERVAL.marker, () => { if (this.scene === SCENES.brief && this.sel) touchMarker(this.sel); });
    cx.timer.every(INTERVAL.tick, (c) => c.notify());
  }

  makeFields() {
    this.needDone.makeInput();
    this.qState = this.field(InputState.new({ placeholder: TEXT.searchTabs, value: this.qState?.value() ?? "" }), "q", "qFocus");
    this.tqState = this.field(InputState.new({ placeholder: TEXT.searchEvents, value: this.tqState?.value() ?? "" }), "tq", "tqFocus");
  }

  onLanguage(cx) {
    this.makeFields();
    this.rebuildFields();
    cx.notify();
  }

  field(state, key, flag) {
    state.on("change", (_e, cx) => { this[key] = state.value().toLowerCase(); this.bin = -1; cx.notify(); });
    state.on("focus", (_e, cx) => { this.typing = true; this[flag] = true; cx.notify(); });
    state.on("blur", (_e, cx) => { this.typing = false; this[flag] = false; cx.notify(); });
    return state;
  }

  arrive(p, cx) {
    if (!this.store.running) return;
    const first = this.order()[0]?.id ?? null;
    const tab = p?.role === ROLES.brief && p.tab ? p.tab : null;
    const back = p?.restore ?? null;
    this.sel = tab ?? (typeof back?.sel === "string" ? back.sel : first);
    if (back) this.restoreFields(back);
    if (back?.scene === SCENES.settings) this.openSettings(cx);
    else if (tab) { this.open(tab, cx); if (back) this.restoreView(back); }
    else cx.notify();
  }

  async close() {
    this.store.stop();
    this.closePopup();
    const own = props()?.overlay;
    const handed = Boolean(own) && shared(SHARED.handoff) === own;
    if (handed) setShared(SHARED.handoff, null);
    if (own && shared(SHARED.window) === own) setShared(SHARED.window, null);
    if (!handed && this.scene === SCENES.brief && this.sel) {
      markSeen(this.sel, Date.now());
      await clearMarker(this.sel);
    }
  }

  get narrow() {
    return (this.size?.width ?? WINDOW.width) < RESIZE.narrow;
  }

  get short() {
    return (this.size?.height ?? WINDOW.height) < RESIZE.short;
  }

  onSize(size, cx) {
    const was = `${this.narrow}${this.short}`;
    this.size = size;
    if (`${this.narrow}${this.short}` !== was) cx.notify();
  }

  context(t, rows, row, now) {
    const entry = this.store.docOf(this.sel);
    this.model = entry.state === "ok" ? briefOf(entry.doc, this.seenAt) : null;
    this.hint = hintOf(row);
    return {
      narrow: this.narrow, short: this.short, scene: this.scene, settings: this.settings, fields: this.fields, activeField: this.activeField,
      onSettings: (_e, cx) => (this.scene === SCENES.settings ? this.back(cx) : this.openSettings(cx)), onSave: (id, value, cx) => this.save(id, value, cx), onPickOpen: (id, open, cx) => this.pickOpen(id, open, cx), onOther: (id, cx) => this.other(id, cx), onSettingsRetry: (_e, cx) => this.loadSettings(cx),
      t, rows, tab: row, now, model: this.model, hint: this.hint, sel: this.sel, scroll: this.scroll, indexState: this.store.indexState, notices: daemonNotice({ t }, this.store, this.restarting, (cx) => this.restart(cx)), view: this.view, filter: this.filter, q: this.q, qState: this.qState, qFocus: this.qFocus,
      refreshing: this.refreshUntil > now || row.writing === WRITING, openLane: shared(SHARED.popup)?.lane ?? -1, openDecs: this.openDecs, needsAll: this.needsAll, onNeedsMore: (cx) => { this.needsAll = true; cx.notify(); }, tlSec: this.tlSec,
      need: this.needDone.bind(this.store.mode === MODE.api),
      tq: this.tq, tqState: this.tqState, tqFocus: this.tqFocus, bin: this.bin, hoverBin: this.hoverBin, position: rows.findIndex((r) => r.id === row.id) + 1, total: rows.length,
      onOpen: (tab, cx) => this.open(tab, cx), onBack: (_e, cx) => this.back(cx), onRefresh: (_e, cx) => this.refresh(cx, false), onRefreshAll: (_e, cx) => this.refresh(cx, true),
      onView: (v, cx) => { this.view = v; this.bin = -1; this.hoverBin = null; cx.notify(); }, onFilter: (s, cx) => { this.toggle(this.filter, s); cx.notify(); },
      onJump: (terminal) => this.jump(terminal), onLaneToggle: (i, b, cx) => this.toggleLane(i, b, cx), toggleDec: (id, cx) => { this.toggle(this.openDecs, id); cx.notify(); },
      onSec: (k, cx) => { this.toggle(this.tlSec, k); this.bin = -1; this.hoverBin = null; cx.notify(); }, onBin: (i, cx) => { this.bin = this.bin === i ? -1 : i; cx.notify(); },
      onHoverBin: (i, on, cx) => { this.hoverBin = on ? i : this.hoverBin === i ? null : this.hoverBin; cx.notify(); }, onClearBin: (cx) => { this.bin = -1; cx.notify(); },
    };
  }

  toggle(set, key) {
    if (!set.delete(key)) set.add(key);
  }

  body(c) {
    const entry = this.store.docOf(this.sel);
    const lines = notice(c, entry, this.store, this.restarting, (cx) => this.restart(cx));
    const view = this.model ? VIEW_FN[this.view](c) : null;
    const pinned = this.view === VIEW_PINNED && !this.short;
    const frame = v_flex().id("body").flex_1().min_h(0).gap(SIZE.gapMd).px(SIZE.gutter).py(SIZE.cardPadV);
    return (pinned ? frame.overflow_y_hidden() : frame.overflow_y_scrollbar()).children(lines).when(Boolean(view), (e) => e.child(view));
  }

  render() {
    const t = tokens();
    const now = Date.now();
    const rows = this.rows();
    const row = rows.find((r) => r.id === this.sel) ?? { id: this.sel ?? "", name: this.sel ?? "", space: "", status: STATUS.idle, writing: "", hintPercent: null, recapAt: null };
    const c = this.context(t, rows, row, now);
    const brief = this.scene === SCENES.brief;
    const prefs = this.scene === SCENES.settings;
    return v_flex().id("tab-recap").relative().size_full().bg(t.surface).text_color(t.fg).text_size(SIZE.body).track_focus(this.handle)
      .on_key_down((e, cx) => this.onKey(e, cx)).on_mouse_down("left", () => { this.resizing = false; if (!this.typing) this.handle.focus(); })
      .on_mouse_up("left", (e) => released(this, e)).on_size_change((size, cx) => this.onSize(size, cx)).child(prefs ? settingsBar(c) : brief ? briefBar(c) : fleetBar(c))
      .child(prefs ? settingsView(c) : brief ? this.body(c) : fleetView(c)).when(!prefs, (e) => e.child(footer(t))).child(grip(this, t));
  }
}
