import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { focused, openOverlay, panes, shared, spaces } from "herdr";
import { COLUMN_ID, DOC, ROLES, SHARED, STATUS, TINT } from "../constants.js";
import { columnFocus, columnOf } from "../column-model.js";
import { countBy } from "../derive.js";
import { SIZE } from "../metrics.js";
import { liveTabs } from "../model.js";
import { TEXT } from "../text.js";
import { tint, tokens } from "../theme.js";
import { cardHead } from "../ui/card.js";
import { meter } from "../ui/meter.js";
import { status } from "../ui/status.js";
import { windowSpec } from "../window-size.js";

function header(t, model, tabs, open) {
  const { tab, agent, context, hint } = model;
  const blocked = countBy(tabs, STATUS.blocked);
  const working = countBy(tabs, STATUS.working);
  return v_flex().id("column-header").flex_none().gap(SIZE.gapSm).p(SIZE.padSm).bg(t.raised)
    .border_b(SIZE.border).border_color(t.border).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(TEXT.column.openBrief).on_click(open)
    .child(h_flex().gap(SIZE.gap).items_center().child(div().flex_1().min_w(0).font_semibold().truncate().child(tab.name))
      .when(Boolean(model.status), (e) => e.child(div().flex_none().child(status(t, model.status, SIZE.icon)))))
    .when(Boolean(agent) && agent !== tab.name, (e) => e.child(div().text_color(t.muted).truncate().child(agent)))
    .when(typeof context === "number", (e) => e.child(h_flex().gap(SIZE.gap).items_center().text_size(SIZE.hint).text_color(t.dim)
      .child(meter(t, context, null, hint)).child(div().flex_none().child(`${context}%`))))
    .child(h_flex().gap(SIZE.gapSm).flex_wrap().text_size(SIZE.hint).text_color(t.muted)
      .child(div().text_color(blocked ? t.blocked : t.muted).child(TEXT.needs(blocked)))
      .child(div().child(TEXT.workingCount(working))));
}

function section(t, entry, labels, open) {
  const urgent = entry.key === DOC.needs;
  const color = urgent ? t.blocked : t.fg;
  return v_flex().id(`column-${entry.key}`).flex_none().gap(SIZE.gapSm).px(SIZE.padSm).py(SIZE.rowPadV)
    .rounded(SIZE.radiusSm).border(SIZE.border).border_color(urgent ? tint(t.blocked, TINT.needBorder) : t.border)
    .bg(urgent ? tint(t.blocked, TINT.need) : t.raised).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(open)
    .child(cardHead(t, labels[entry.key], null, urgent ? color : t.dim))
    .children(entry.lines.map((line) => div().min_w(0).text_color(color).child(line)));
}

export default class Column {
  render() {
    const t = tokens();
    const all = spaces();
    const target = columnFocus(focused(), panes(), all);
    const model = columnOf(target, shared(SHARED.rows) ?? [], shared(SHARED.column));
    const open = () => openOverlay(windowSpec({ role: ROLES.brief, tab: model.recapTab ?? model.tab.id }));
    const labels = { needs: TEXT.pills.blocked, goal: TEXT.column.goal, now: TEXT.now, next: TEXT.next, done: TEXT.sections.done, decisions: TEXT.decisions, links: TEXT.column.links };
    const empty = {
      noAgent: TEXT.column.noAgent, unfollowed: TEXT.column.unfollowed, noRecap: TEXT.noRecap, down: TEXT.down, loading: TEXT.column.loading,
      unreadable: TEXT.unreadable, newer: TEXT.older,
    }[model.empty];
    return v_flex().id(COLUMN_ID).size_full().min_w(0).min_h(0).bg(t.surface).text_color(t.fg).text_size(SIZE.text)
      .when(Boolean(model.tab), (e) => e.child(header(t, model, liveTabs(all), open)))
      .child(v_flex().id(`column-body-${target.tab?.id ?? ""}-${target.pane?.terminal ?? ""}`).flex_1().min_h(0)
        .overflow_y_scrollbar().gap(SIZE.gapSm).p(SIZE.padSm)
        .when(Boolean(empty), (e) => e.child(div().text_color(model.empty === "down" ? t.working : t.dim).child(empty)))
        .children((model.sections ?? []).map((entry) => section(t, entry, labels, open))));
  }
}
