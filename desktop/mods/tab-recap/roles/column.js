import { div } from "gpui-kit";
import { h_flex, ScrollHandle, TextView, v_flex } from "gpui-base";
import { focused, openOverlay, panes, run, shared, spaces, theme } from "herdr";
import { COLUMN_ID, DOC, ROLES, SHARED, STATUS, TINT, WEB_URL } from "../constants.js";
import { COLUMN_DASH } from "../column-content.js";
import { columnFocus, columnOf } from "../column-model.js";
import { linkify } from "../column-links.js";
import { openLink } from "../commands.js";
import { SIZE } from "../metrics.js";
import { TEXT } from "../text.js";
import { ago, sizeOf } from "../time.js";
import { tint, tokens } from "../theme.js";
import { btn } from "../ui/button.js";
import { cardHead } from "../ui/card.js";
import { icon } from "../ui/icon.js";
import { statusColor } from "../ui/status.js";
import { windowSpec } from "../window-size.js";

const DETAIL = SIZE.gap + SIZE.bulletGap;
const RIGHT_PAD = SIZE.pad + SIZE.gap;
const TITLE_MIN = 96;
const NOTE = "\u00a0· ";
const line = (size, height) => div().min_w(0).whitespace_normal().text_size(size).line_height(`${height}px`);
const prose = () => line(SIZE.text, SIZE.pill);
const small = () => line(SIZE.hint, SIZE.lead);
const title = () => line(SIZE.body, SIZE.pill).font_semibold();
const rule = (t) => div().flex_none().h(SIZE.border).bg(t.border);

function needsPill(t, count, go) {
  return h_flex().id("column-needs-jump").flex_none().h(SIZE.pill).px(SIZE.pillPad).items_center().rounded(SIZE.round)
    .bg(tint(t.blocked, TINT.pill)).text_color(t.blocked).text_size(SIZE.hint).font_semibold().whitespace_nowrap()
    .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(go).child(`${TEXT.pills.blocked} · ${count}`);
}

function header(t, model, go) {
  const open = () => openOverlay(windowSpec({ role: ROLES.brief, tab: model.recapTab }));
  const actions = h_flex().flex_none().gap(SIZE.gapSm).items_center()
    .when(model.needs > 0, (e) => e.child(needsPill(t, model.needs, go)))
    .child(btn(t, TEXT.views.brief, { id: "column-brief", disabled: !model.recapTab, tip: TEXT.column.openBrief, onClick: open }));
  return h_flex().id("column-header").flex_none().flex_wrap().items_center().justify_between().gap(SIZE.gap)
    .pl(SIZE.pad).pr(RIGHT_PAD).py(SIZE.gapSm).bg(t.chrome).border_b(SIZE.border).border_color(t.border)
    .child(title().flex_1().min_w(TITLE_MIN).child(model.tab?.name || TEXT.column.title))
    .when(Boolean(model.tab), (e) => e.child(actions));
}

function laneAction(t, lane, id, row) {
  const decorated = row.when(lane.focused, (e) => e.bg(t.selected)).rounded(SIZE.radiusSm);
  if (!lane.jump) return decorated;
  return decorated.id(id).cursor_pointer().tooltip(TEXT.jump).hover((s) => s.bg(t.hover))
    .on_click(() => run("pane.focus", { pane: lane.jump })).child(icon("jump", SIZE.iconSm, t.muted));
}

function statusLine(t, lane) {
  const color = statusColor(t, lane.status);
  const label = TEXT.column.status[lane.status] ?? TEXT.pills[lane.status] ?? TEXT.pills.unknown;
  const meta = [lane.agent, lane.id !== lane.name || lane.duplicate ? lane.id : "", lane.fromScreen ? TEXT.column.screen : ""].filter(Boolean);
  return h_flex().items_start().gap(SIZE.bulletGap).flex_1().min_w(0).text_size(SIZE.hint).line_height(`${SIZE.lead}px`)
    .child(div().mt(SIZE.gapSm).flex_none().size(SIZE.gap).rounded(SIZE.round).bg(color))
    .child(h_flex().flex_1().min_w(0).flex_wrap().gap_x(SIZE.gap).gap_y(0)
      .child(small().text_color(color).font_semibold().child(label))
      .when(meta.length > 0, (e) => e.child(small().text_color(t.muted).child(meta.join(" ")))));
}

function contextLine(t, lane) {
  if (lane.stage?.text) return small().pl(DETAIL).text_color(t.working).child(lane.stage.text);
  if (lane.hint && Number.isFinite(lane.hint.percent) && Number.isFinite(lane.hint.window)) {
    return small().pl(DETAIL).text_color(t.working).child(TEXT.column.compact(lane.hint.percent, sizeOf(lane.hint.window)));
  }
  return typeof lane.context === "number" ? small().pl(DETAIL).text_color(t.muted).child(`${lane.context}%`) : null;
}

function gitLine(t, lane) {
  if (lane.notes.some((note) => note.kind === "git")) return null;
  const git = lane.git;
  const details = [git?.branch || lane.branch, git?.ahead ? TEXT.column.gitAhead(git.ahead) : "", git?.changed ? TEXT.column.gitChanged(git.changed) : ""].filter(Boolean);
  return details.length ? small().pl(DETAIL).text_color(t.muted).child(details.join(NOTE)) : null;
}

function notesOf(t, lane, now) {
  return lane.notes.map((note) => {
    const age = Number.isFinite(note.at) ? ` ${ago(now - note.at)}` : "";
    const details = Array.isArray(note.details) ? note.details : [];
    return small().pl(DETAIL).text_color(t.muted).child([`${note.label}${age}`, ...details].join(NOTE));
  });
}

function promptQuote(t, prompt, id, expanded, toggle) {
  const canExpand = prompt.full !== prompt.preview;
  return small().id(id).ml(DETAIL - SIZE.lineLeft - SIZE.headGap).pl(SIZE.headGap)
    .border_l(SIZE.lineLeft).border_color(t.border).text_color(t.muted).tooltip(TEXT.column.lastPrompt)
    .when(canExpand, (e) => e.cursor_pointer().rounded(SIZE.tiny).hover((s) => s.bg(t.hover)).on_click(toggle))
    .child(expanded ? prompt.full : prompt.preview);
}

function laneBlock(t, lane, i, state) {
  const id = `column-lane-${i}-${lane.id}`;
  const toggle = (_event, cx) => {
    if (state.open.get(id) === lane.prompt.full) state.open.delete(id);
    else state.open.set(id, lane.prompt.full);
    cx.notify();
  };
  const statusRow = h_flex().items_start().gap(SIZE.gap).child(statusLine(t, lane));
  const name = h_flex().items_center().gap(SIZE.gap).child(title().flex_1().child(lane.name));
  const details = [contextLine(t, lane), gitLine(t, lane), ...notesOf(t, lane, state.now)].filter(Boolean);
  return v_flex().gap(SIZE.gapSm)
    .when(!lane.duplicate, (e) => e.child(laneAction(t, lane, id, name)))
    .child(lane.duplicate ? laneAction(t, lane, id, statusRow) : statusRow)
    .children(details).when(Boolean(lane.prompt.full), (e) => e.child(promptQuote(t, lane.prompt, `${id}-prompt`, state.open.get(id) === lane.prompt.full, toggle)));
}

function metadata(t, meta, now) {
  const fields = [Number.isFinite(meta?.at) ? ago(now - meta.at) : "", meta?.backend, meta?.writing ? TEXT.column.writing : ""].filter(Boolean);
  const banner = h_flex().flex_wrap().gap_x(SIZE.gap).gap_y(SIZE.gapSm).items_start()
    .child(cardHead(t, TEXT.column.title, null, t.fg))
    .children(fields.map((field) => small().text_color(field === TEXT.column.writing ? t.accent : t.muted).child(`· ${field}`)));
  return v_flex().gap(SIZE.gap).child(rule(t)).child(banner)
    .when(Boolean(meta?.stale || meta?.legacy), (e) => e.child(small().text_color(t.working).child(
      meta?.stale ? TEXT.column.stale(meta.stale.daemon, meta.stale.plugin) : TEXT.daemonOlder)));
}

const escapeMarkup = (text) => text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
const escapeMarkdown = (text) => escapeMarkup(text.replace(/[\\`*_{}\[\]()#+!|~]/g, "\\$&"));

function linkMarkup(piece) {
  const label = escapeMarkdown(piece.text);
  if (!WEB_URL.test(piece.url ?? "")) return label;
  const url = piece.url.replace(/[<>\\]/g, encodeURIComponent);
  return `[${label}](<${url}> "${escapeMarkup(piece.url)}")`;
}

function recapText(t, text, webs, id) {
  const pieces = linkify(text.replaceAll("**", ""), webs);
  const urls = [...new Set(pieces.flatMap((each) => WEB_URL.test(each.url ?? "") ? [each.url] : []))];
  if (!urls.length) return prose().flex_1().child(pieces.map((piece) => piece.text).join(""));
  const rich = TextView.markdown(id, pieces.map(linkMarkup).join("")).raw_html(false)
    .min_w(0).flex_1().text_size(SIZE.text).line_height(`${SIZE.pill}px`).text_color(t.fg)
    .on_link_click((url) => openLink(url));
  return urls.length === 1 ? div().id(`${id}-target`).flex_1().min_w(0).tooltip(urls[0]).child(rich) : rich;
}

function factRow(t, fact, id, color, webs) {
  const body = recapText(t, fact.text, webs, id);
  if (!fact.bullet) return body;
  return h_flex().items_start().gap(SIZE.bulletGap)
    .child(h_flex().w(SIZE.gap).h(SIZE.pill).flex_none().items_center().justify_center()
      .child(div().size(SIZE.gapSm).rounded(SIZE.round).bg(color)))
    .child(body);
}

function section(t, entry, label, webs, id) {
  const urgent = entry.key === DOC.needs && entry.lines.length > 0;
  const row = v_flex().id(id).gap(SIZE.gapSm)
    .when(urgent, (e) => e.mx(-SIZE.gap).px(SIZE.gap).py(SIZE.gapSm).rounded(SIZE.radiusSm).bg(tint(t.blocked, TINT.need)))
    .when(Boolean(label), (e) => e.child(cardHead(t, label, null, urgent ? t.blocked : t.muted)));
  return entry.lines.length
    ? row.children(entry.lines.map((fact, i) => factRow(t, fact, `${id}-${i}`, urgent ? t.blocked : t.dim, webs)))
    : row.child(prose().text_color(t.dim).child(COLUMN_DASH));
}

function emptyText(key) {
  return {
    noAgent: TEXT.column.noAgent, unfollowed: TEXT.column.unfollowed, noRecap: TEXT.noRecap, loading: TEXT.column.loading,
    unreadable: TEXT.unreadable, newer: TEXT.older, noIndex: TEXT.noIndex,
  }[key];
}

function content(t, model, state) {
  const rows = [];
  let needsAt = null;
  if (model.notice) rows.push(small().text_color(t.working).child(TEXT[model.notice]));
  rows.push(...model.warnings.map((warning) => small().text_color(t.working).child(warning)));
  if (model.error) rows.push(small().text_color(t.blocked).child(TEXT.column.error(model.error)));
  if (!model.lanes) return { rows: [...rows, small().text_color(t.muted).child(TEXT.column.noAgent)], needsAt };
  const multiple = model.groups.length > 1;
  if (multiple) rows.push(metadata(t, model.meta, state.now));
  const labels = { goal: TEXT.column.goal, now: TEXT.now, needs: TEXT.pills.blocked, done: TEXT.sections.done, decisions: TEXT.decisions, next: TEXT.next, links: TEXT.column.links };
  const showMeta = Boolean(model.meta);
  model.groups.forEach((group, i) => {
    if (i) rows.push(rule(t));
    if (multiple && group.task !== null) rows.push(title().child(group.task || TEXT.column.task(i + 1)));
    rows.push(...group.lanes.map((lane) => laneBlock(t, { ...lane, duplicate: model.lanes === 1 && lane.name === model.tab?.name }, i, state)));
    if (!multiple && showMeta) rows.push(metadata(t, model.meta, state.now));
    const webs = group.lanes.map((lane) => lane.web);
    group.sections.forEach((entry, j) => {
      if (needsAt === null && entry.key === DOC.needs && entry.lines.length) needsAt = rows.length;
      rows.push(section(t, entry, labels[entry.key] ?? entry.label, webs, `column-section-${i}-${j}`));
    });
  });
  if (!model.groups.some((group) => group.sections.length) && model.harness.length) {
    rows.push(cardHead(t, TEXT.column.harness, null, t.muted), ...model.harness.map((text) => prose().child(text)));
  }
  if (model.empty) rows.push(small().text_color(t.muted).child(emptyText(model.empty)));
  return { rows, needsAt };
}

export default class Column {
  init() {
    this.scroll = ScrollHandle.new();
    this.prompts = new Map();
    this.tab = null;
  }

  close() {
    this.scroll.release();
  }

  render() {
    const t = { ...tokens(), done: theme().done };
    const target = columnFocus(focused(), panes(), spaces());
    const model = columnOf(target, shared(SHARED.rows) ?? [], shared(SHARED.column));
    const tab = model.tab?.id ?? null;
    if (tab !== this.tab) {
      this.tab = tab;
      this.prompts.clear();
      this.scroll.release();
      this.scroll = ScrollHandle.new();
    }
    const { rows, needsAt } = content(t, model, { now: Date.now(), open: this.prompts });
    const go = (_event, cx) => {
      if (needsAt === null) return;
      this.scroll.scroll_to_item(needsAt);
      cx.notify();
    };
    return v_flex().id(COLUMN_ID).size_full().min_w(0).min_h(0).bg(t.surface).text_color(t.fg)
      .child(header(t, model, go))
      .child(v_flex().id(`column-body-${tab ?? ""}`).flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .gap(SIZE.gapMd).pl(SIZE.pad).pr(RIGHT_PAD).py(SIZE.gapMd).children(rows.map((row) => div().flex_none().w_full().child(row))));
  }
}
