import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { closeOverlay, focused, layout, nextCommand, openOverlay, props, run, setShared, shared } from "herdr";
import { COLUMN_ID, INTERVAL, ROLES, SHARED, STATUS, TINT } from "../constants.js";
import { columnShown } from "../column-model.js";
import { copyPlace, copyShown } from "../copy-place.js";
import { debugFor } from "../debug.js";
import { countBy, worstOf } from "../derive.js";
import { LOOP, SIZE } from "../metrics.js";
import { TEXT } from "../text.js";
import { loadLanguage } from "../settings.js";
import { liveTabs } from "../model.js";
import { Store } from "../store.js";
import { tint, tokens } from "../theme.js";
import { status } from "../ui/status.js";
import { windowSpec } from "../window-size.js";
import { announce } from "./notify.js";

export default class Chip {
  init(_p, cx) {
    this.debug = debugFor(ROLES.chip, () => ({ place: copyPlace(ROLES.chip) }));
    const overlay = props()?.overlay;
    this.store = new Store({ visible: () => !overlay || copyShown(ROLES.chip) });
    this.closed = false;
    this.readingLanguage = false;
    cx.timer.every(INTERVAL.tick, () => this.refreshLanguage());
    cx.spawn(async (c) => {
      if (!this.closed) await this.store.start(c, () => this.publish(), INTERVAL.poll);
    });
    cx.spawn(async (c) => {
      while (!this.closed) {
        const name = await nextCommand();
        if (this.closed) return;
        if (name === ROLES.fleet) this.toggle();
        else if (name === ROLES.brief) this.openBrief();
        else if (name === ROLES.column) run("layout.toggle", { id: COLUMN_ID });
        c.notify();
      }
    });
  }

  close() {
    this.closed = true;
    this.store.stop();
    return this.debug?.close();
  }

  async refreshLanguage() {
    if (this.closed || this.readingLanguage || !copyShown(ROLES.chip) || !columnShown(layout())) return;
    this.readingLanguage = true;
    try { await loadLanguage(); } finally { this.readingLanguage = false; }
  }

  openBrief() {
    const tab = focused()?.tab;
    if (tab) openOverlay(windowSpec({ role: ROLES.brief, tab }));
  }

  publish() {
    if (!this.store.running) return;
    const rows = this.store.rows;
    const text = JSON.stringify(rows);
    if (JSON.stringify(shared(SHARED.rows)) !== text) setShared(SHARED.rows, rows);
    announce(this.store, rows);
  }

  toggle() {
    const open = shared(SHARED.window);
    if (open) {
      try { closeOverlay(open); setShared(SHARED.window, null); return; } catch { setShared(SHARED.window, null); }
    }
    openOverlay(windowSpec({ role: ROLES.fleet }));
  }

  render() {
    const shown = columnShown(layout());
    if (this.debug?.enabled) {
      const place = copyPlace(ROLES.chip);
      this.debug.changed("render", { place, chipVisible: place.shown && !shown });
    }
    if (shown) return div();
    const t = tokens();
    const tabs = liveTabs().filter((x) => x.status !== null);
    const blocked = countBy(tabs, STATUS.blocked);
    const body = h_flex().id("tab-recap-chip").h(SIZE.chipBody).pl(SIZE.chipLeft).pr(SIZE.ctlPad).gap(SIZE.chipGap).items_center().rounded(SIZE.round).border(SIZE.border)
      .border_color(blocked ? tint(t.blocked, TINT.chip) : t.border).bg(t.raised).cursor_pointer().on_click(() => this.toggle())
      .child(status(t, worstOf(tabs), SIZE.icon)).child(div().font_semibold().text_size(SIZE.text).child(TEXT.needs(blocked)))
      .child(div().text_size(SIZE.text).text_color(t.muted).child(TEXT.workingCount(countBy(tabs, STATUS.working))));
    return div().relative().p(SIZE.chipRing / 2)
      .when(blocked > 0, (e) => e.child(div().absolute().left(0).top(0).w_full().h_full().rounded(SIZE.round).bg(tint(t.blocked, TINT.ring)).loop("opacity", LOOP.ring)))
      .child(body);
  }
}
