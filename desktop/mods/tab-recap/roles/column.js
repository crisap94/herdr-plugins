import { div } from "gpui-kit";
import { h_flex, ScrollHandle, TextView, v_flex } from "gpui-base";
import { openOverlay, run, settings, theme } from "herdr";
import { COLUMN_ID, DOC, MS, ROLES, STATUS, TINT, WEB_URL } from "../constants.js";
import { COLUMN_DASH, localPaths } from "../column-content.js";
import { ColumnData, RECENT_SCOPES } from "../column-data.js";
import { displayLinks } from "../column-links.js";
import { ColumnScroll } from "../column-scroll.js";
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
const HEADER_WRAP = 280;
const PROMPT_LINES = 2;
const PROMPT_HEIGHT = PROMPT_LINES * SIZE.lead;
const NOTE = "\u00a0· ";
const line = (size, height) => div().min_w(0).whitespace_normal().text_size(size).line_height(`${height}px`);
const prose = () => line(SIZE.text, SIZE.pill);
const small = () => line(SIZE.hint, SIZE.lead);
const title = () => line(SIZE.body, SIZE.pill).font_semibold();
const rule = (t) => div().flex_none().h(SIZE.border).bg(t.border);

function needsPill(t, count, go) {
  return h_flex().id("column-needs-jump").flex_none().h(SIZE.pill).px(SIZE.pillPad).items_center().rounded(SIZE.round)
    .bg(tint(t.blocked, TINT.pill)).text_color(t.blocked).text_size(SIZE.hint).font_semibold().whitespace_nowrap()
    .gap(SIZE.gapSm).cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(`${TEXT.pills.blocked} · ${count}`)
    .on_click(go).child(div().size(SIZE.headGap).rounded(SIZE.round).bg(t.blocked)).child(String(count));
}

function header(t, model, go, narrow) {
  const open = () => openOverlay(windowSpec({ role: ROLES.brief, tab: model.recapTab }));
  const actions = h_flex().flex_none().gap(SIZE.gapSm).items_center()
    .when(model.needs > 0, (e) => e.child(needsPill(t, model.needs, go)))
    .child(btn(t, TEXT.views.brief, { id: "column-brief", disabled: !model.recapTab, tip: TEXT.column.openBrief, onClick: open }));
  return h_flex().id("column-header").flex_none().when(narrow, (e) => e.flex_wrap()).items_center().justify_between().gap(SIZE.gap)
    .pl(SIZE.pad).pr(RIGHT_PAD).py(SIZE.gapSm).bg(t.chrome).border_b(SIZE.border).border_color(t.border)
    .child(title().flex_1().min_w(narrow ? SIZE.msgH : 0).child(localPaths(model.tab?.name || TEXT.column.title)))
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
  return details.length ? small().pl(DETAIL).text_color(t.muted).child(localPaths(details.join(NOTE))) : null;
}

function notesOf(t, lane, now) {
  return lane.notes.map((note) => {
    const age = Number.isFinite(note.at) ? ` ${ago(now - note.at)}` : "";
    const details = Array.isArray(note.details) ? note.details : [];
    return small().pl(DETAIL).text_color(t.muted).child(localPaths([`${note.label}${age}`, ...details].join(NOTE)));
  });
}

function promptQuote(t, lane, id, state, toggle) {
  const prompt = lane.prompt;
  const measured = state.promptSizes.get(id);
  const large = measured?.text === prompt.full ? measured.large : prompt.preview !== prompt.full;
  const folded = !state.open.has(lane.id);
  const body = small().id(`${id}-text`).flex_none().child(prompt.full)
    .on_size_change(({ height }, cx) => {
      const large = height / state.zoom > PROMPT_HEIGHT;
      const before = state.promptSizes.get(id);
      if (before?.text === prompt.full && before.large === large) return;
      state.promptSizes.set(id, { text: prompt.full, large });
      if (folded && large !== (before?.text === prompt.full ? before.large : prompt.preview !== prompt.full)) cx.notify();
    });
  const box = v_flex().relative().when(folded, (e) => e.max_h(PROMPT_HEIGHT).overflow_hidden()).child(body)
    .when(large && folded, (e) => e.child(small().absolute().bottom(0).right(0).pl(SIZE.gapSm).bg(t.surface).child("…")));
  return v_flex().id(id).ml(DETAIL - SIZE.lineLeft - SIZE.headGap).pl(SIZE.headGap)
    .border_l(SIZE.lineLeft).border_color(t.border).text_color(t.muted).tooltip(TEXT.column.lastPrompt)
    .when(large, (e) => e.cursor_pointer().rounded(SIZE.tiny).hover((s) => s.bg(t.hover)).on_click(toggle))
    .when(Boolean(prompt.sender), (e) => e.child(small().child(TEXT.column.from(prompt.sender))))
    .child(box);
}

function laneBlock(t, lane, i, state) {
  const id = `column-lane-${i}-${lane.id}`;
  const quoteId = `${id}-prompt`;
  const toggle = (_event, cx) => {
    if (state.open.has(lane.id)) state.open.delete(lane.id);
    else state.open.add(lane.id);
    cx.notify();
  };
  const statusRow = h_flex().items_start().gap(SIZE.gap).child(statusLine(t, lane));
  const name = h_flex().items_center().gap(SIZE.gap).child(title().flex_1().child(localPaths(lane.name)));
  const details = [contextLine(t, lane), gitLine(t, lane), ...notesOf(t, lane, state.now)].filter(Boolean);
  return v_flex().gap(SIZE.gapSm)
    .when(!lane.duplicate, (e) => e.child(laneAction(t, lane, id, name)))
    .child(lane.duplicate ? laneAction(t, lane, id, statusRow) : statusRow)
    .children(details).when(Boolean(lane.prompt.full), (e) => e.child(promptQuote(t, lane, quoteId, state, toggle)));
}

function metadata(t, meta, now, stale, loading) {
  const age = Number.isFinite(meta?.at) ? now - meta.at < MS.minute ? TEXT.column.justNow : ago(now - meta.at) : "";
  const state = meta?.writing ? TEXT.column.writing : stale ? TEXT.column.cached : "";
  const backend = typeof meta?.backend === "string" ? meta.backend.trim() : "";
  const model = backend.split("/").at(-1);
  const tip = [backend, stale ? TEXT.column.previous : ""].filter(Boolean).join(" · ");
  const fields = [TEXT.column.title.toUpperCase(), age, state, model].filter(Boolean);
  const field = (text) => small().flex_none().whitespace_nowrap().child(text);
  const mark = h_flex().flex_none().items_center().gap(SIZE.gapSm)
    .child(div().size(SIZE.headGap).rounded(SIZE.round).bg(t.accent))
    .child(field(TEXT.column.updating).text_color(t.muted));
  if (loading) mark.id("column-updating").tooltip(TEXT.column.updatingTip).accessibility_label(TEXT.column.updatingTip);
  else mark.invisible();
  const line = h_flex().id("column-metadata-line").w_full().flex_wrap().gap_x(SIZE.gapSm).text_color(t.fg)
    .when(Boolean(tip), (e) => e.tooltip(tip))
    .children(fields.map((text, at) => field(at ? `· ${text}` : text))).child(mark);
  return v_flex().gap(SIZE.gap).child(rule(t)).child(line)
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

function recapText(t, text, webs, id, short) {
  const { pieces, fileTip } = displayLinks(text, webs, short);
  const urls = [...new Set(pieces.flatMap((each) => WEB_URL.test(each.url ?? "") ? [each.url] : []))];
  if (!urls.length) {
    return prose().id(`${id}-text`).flex_1().when(Boolean(fileTip), (e) => e.tooltip(fileTip))
      .child(pieces.map((piece) => piece.text).join(""));
  }
  const rich = TextView.markdown(id, pieces.map(linkMarkup).join("")).raw_html(false)
    .min_w(0).flex_1().text_size(SIZE.text).line_height(`${SIZE.pill}px`).text_color(t.fg)
    .on_link_click((url) => openLink(url));
  return urls.length === 1 ? div().id(`${id}-target`).flex_1().min_w(0).tooltip(urls[0]).child(rich) : rich;
}

function factRow(t, fact, id, color, webs, short) {
  const body = recapText(t, fact.text, webs, id, short);
  if (!fact.bullet) return body;
  return h_flex().items_start().gap(SIZE.bulletGap)
    .child(h_flex().w(SIZE.gap).h(SIZE.pill).flex_none().items_center().justify_center()
      .child(div().size(SIZE.gapSm).rounded(SIZE.round).bg(color)))
    .child(body);
}

function rowBand(t, element, urgent, first, last) {
  if (!urgent) return element;
  return v_flex().mx(-SIZE.gap).px(SIZE.gap).pt(SIZE.gapSm).bg(tint(t.blocked, TINT.need))
    .when(first, (e) => e.rounded_t(SIZE.radiusSm))
    .when(last, (e) => e.pb(SIZE.gapSm).rounded_b(SIZE.radiusSm)).child(element);
}

function section(t, entry, label, webs, id, add) {
  const urgent = entry.key === DOC.needs && entry.lines.length > 0;
  if (label) {
    add(id, rowBand(t, cardHead(t, label, null, urgent ? t.blocked : t.muted), urgent, true, false));
  }
  const occurrences = new Map();
  for (const [i, fact] of entry.lines.entries()) {
    const factId = uniqueId(`${id}-item-${fact.fact ?? fact.selected ?? fact.text}`, occurrences);
    const item = factRow(t, fact, factId, urgent ? t.blocked : t.dim, webs, entry.key === DOC.links);
    add(factId, rowBand(t, item, urgent, false, i === entry.lines.length - 1), urgent ? 0 : SIZE.gapSm);
  }
  if (!entry.lines.length) add(`${id}-empty`, prose().text_color(t.dim).child(COLUMN_DASH), SIZE.gapSm);
}

function uniqueId(key, occurrences) {
  const count = occurrences.get(key) ?? 0;
  occurrences.set(key, count + 1);
  return count ? `${key}#${count}` : key;
}

function emptyText(key) {
  return {
    noAgent: TEXT.column.noAgent, unfollowed: TEXT.column.unfollowed, noRecap: TEXT.noRecap, loading: TEXT.column.loading,
    unreadable: TEXT.unreadable, newer: TEXT.older, noIndex: TEXT.noIndex,
  }[key];
}

function content(t, model, state) {
  const rows = [];
  const add = (id, element, gap = SIZE.gapMd) => rows.push({ id, element, gap: rows.length ? gap : 0 });
  let needsAt = null;
  if (model.notice) add("column-notice", small().text_color(t.working).child(TEXT[model.notice]));
  const warnings = new Map();
  for (const warning of model.warnings) add(uniqueId(`column-warning-${warning}`, warnings), small().text_color(t.working).child(localPaths(warning)));
  if (model.error) add("column-error", small().text_color(t.blocked).child(TEXT.column.error(localPaths(model.error))));
  const multiple = model.groups.length > 1;
  const showMeta = model.meta || model.loading || model.headline;
  const meta = () => add("column-meta", metadata(t, model.meta, state.now, model.stale, model.loading));
  if (showMeta && (multiple || !model.groups.length)) meta();
  const labels = { goal: TEXT.column.goal, now: TEXT.now, needs: TEXT.pills.blocked, done: TEXT.sections.done, decisions: TEXT.decisions, next: TEXT.next, links: TEXT.column.links };
  const tasks = new Map();
  model.groups.forEach((group, i) => {
    const key = uniqueId(group.id ?? (group.task || "unassigned"), tasks);
    if (i) add(`column-rule-${key}`, rule(t));
    if (multiple && group.task !== null) add(`column-task-${key}`, title().child(localPaths(group.task || TEXT.column.task(i + 1))));
    for (const lane of group.lanes) {
      add(`column-lane-row-${key}-${lane.id}`, laneBlock(t, { ...lane, duplicate: model.lanes === 1 && lane.name === model.tab?.name }, key, state));
    }
    if (!multiple && showMeta) meta();
    const webs = group.lanes.map((lane) => lane.web);
    const sections = new Map();
    for (const entry of group.sections) {
      if (needsAt === null && entry.key === DOC.needs && entry.lines.length) needsAt = rows.length;
      const id = uniqueId(`column-section-${key}-${entry.key || entry.label}`, sections);
      section(t, entry, labels[entry.key] ?? entry.label, webs, id, add);
    }
  });
  if (!model.groups.some((group) => group.sections.length) && model.harness.length) {
    add("column-harness", cardHead(t, TEXT.column.harness, null, t.muted));
    const entries = new Map();
    for (const text of model.harness) add(uniqueId(`column-harness-${text}`, entries), prose().child(localPaths(text)));
  }
  if (model.indexStatus) add("column-index-status", small().text_color(statusColor(t, model.indexStatus))
    .child(TEXT.column.status[model.indexStatus] ?? TEXT.pills[model.indexStatus] ?? TEXT.pills.unknown));
  if (model.headline) add("column-headline", small().id("column-headline-text").text_color(t.muted)
    .truncate().tooltip(localPaths(model.headline)).child(localPaths(model.headline)));
  if (model.empty) add("column-empty", small().text_color(t.muted).child(emptyText(model.empty)));
  return { rows, needsAt };
}

export default class Column {
  init(_props, cx) {
    this.scroll = new ColumnScroll(ScrollHandle.new());
    this.data = new ColumnData();
    this.data.start(cx);
    this.prompts = new Map();
    this.promptSizes = new Map();
    this.narrow = false;
    this.tab = null;
    this.recapClock = null;
    this.now = Date.now();
    this.hasRecap = false;
    cx.timer.every(MS.minute, (clock) => {
      if (!this.hasRecap) return;
      this.now = Date.now();
      clock.notify();
    });
  }

  close() {
    this.scroll.release();
    return this.data.stop();
  }

  render(cx) {
    const t = { ...tokens(), done: theme().done };
    const model = this.data.render(cx);
    const tab = model.tab?.id ?? null;
    this.hasRecap = model.meta !== null;
    const changedTab = tab !== this.tab;
    this.tab = tab;
    const recapClock = `${model.recapTab ?? ""}:${model.meta?.at ?? ""}`;
    if (recapClock !== this.recapClock) {
      this.recapClock = recapClock;
      this.now = Date.now();
    }
    if (changedTab || !this.prompts.has(tab)) {
      const prompts = this.prompts.get(tab) ?? new Set();
      this.prompts.delete(tab);
      this.prompts.set(tab, prompts);
      if (this.prompts.size > RECENT_SCOPES) this.prompts.delete(this.prompts.keys().next().value);
    }
    const zoom = settings().zoom || 1;
    if (changedTab) this.promptSizes.clear();
    const { rows, needsAt } = content(t, model, { now: this.now, open: this.prompts.get(tab), promptSizes: this.promptSizes, zoom });
    const marker = this.scroll.layout(tab, rows.map((each) => each.id));
    const go = (_event, cx) => {
      if (needsAt === null) return;
      this.scroll.reveal(needsAt);
      cx.notify();
    };
    const body = v_flex().id(`column-body-${tab ?? ""}`).relative().flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll.handle)
      .pl(SIZE.pad).pr(RIGHT_PAD).py(SIZE.gapMd).children(rows.map(({ id, element, gap }) =>
        div().id(id).flex_none().w_full().pt(gap)
          .on_size_change(({ height }, cx) => this.scroll.measure(tab, id, height / zoom, cx)).child(element)));
    if (marker) body.child(div().id("column-scroll-anchor").absolute().top(marker.y).left(0).w(0).h(marker.height + SIZE.border));
    return v_flex().id(COLUMN_ID).size_full().min_w(0).min_h(0).bg(t.surface).text_color(t.fg)
      .on_size_change(({ width }, cx) => {
        const narrow = width / zoom < HEADER_WRAP;
        if (this.narrow === narrow) return;
        this.narrow = narrow;
        cx.notify();
      })
      .child(header(t, model, go, this.narrow)).child(body);
  }
}
