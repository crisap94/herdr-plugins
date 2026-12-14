import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { closeOverlay, focused, layout, nextCommand, openOverlay, panes, run, setShared, shared, spaces } from "herdr";
import { COLUMN_ID, INTERVAL, ROLES, SHARED, STATUS, TINT } from "../constants.js";
import { columnFocus, columnRecap, columnShown } from "../column-model.js";
import { countBy, worstOf } from "../derive.js";
import { LOOP, SIZE } from "../metrics.js";
import { TEXT } from "../text.js";
import { liveTabs } from "../model.js";
import { Store } from "../store.js";
import { tint, tokens } from "../theme.js";
import { status } from "../ui/status.js";
import { windowSpec } from "../window-size.js";
import { announce } from "./notify.js";

export default class Chip {
  init(_p, cx) {
    this.store = new Store({ keepDocs: false });
    this.column = null;
    this.store.start(cx, (c) => this.publish(c), INTERVAL.poll);
    cx.spawn(async (c) => {
      for (;;) {
        const name = await nextCommand();
        if (name === ROLES.fleet) this.toggle();
        else if (name === ROLES.brief) this.openBrief();
        else if (name === ROLES.column) run("layout.toggle", { id: COLUMN_ID });
        c.notify();
      }
    });
  }

  close() {
    this.store.stop();
  }

  openBrief() {
    const tab = focused()?.tab;
    if (tab) openOverlay(windowSpec({ role: ROLES.brief, tab }));
  }

  publish() {
    const rows = this.store.rows;
    const text = JSON.stringify(rows);
    if (JSON.stringify(shared(SHARED.rows)) !== text) setShared(SHARED.rows, rows);
    this.publishColumn();
    announce(this.store, rows);
  }

  publishColumn() {
    const target = this.column;
    const recap = target ? columnRecap(this.store.docOf(target.tab).doc, target.terminal) : null;
    const source = { indexState: this.store.indexState, daemon: this.store.daemon, recap };
    if (JSON.stringify(shared(SHARED.column)) !== JSON.stringify(source)) setShared(SHARED.column, source);
  }

  followColumn(cx) {
    const { tab, pane } = columnShown(layout()) ? columnFocus(focused(), panes(), spaces()) : {};
    const target = pane?.terminal ? { tab: tab.id, terminal: pane.terminal } : null;
    if (this.column?.tab === target?.tab && this.column?.terminal === target?.terminal) return;
    this.column = target;
    cx.spawn(async (c) => {
      if (!this.store.running || this.column !== target) return;
      const id = target?.tab ?? null;
      if (this.store.tracked !== id) await this.store.track(id, c);
      if (this.store.running) this.publishColumn();
    });
  }

  toggle() {
    const open = shared(SHARED.window);
    if (open) {
      try { closeOverlay(open); setShared(SHARED.window, null); return; } catch { setShared(SHARED.window, null); }
    }
    openOverlay(windowSpec({ role: ROLES.fleet }));
  }

  render(cx) {
    this.followColumn(cx);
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
