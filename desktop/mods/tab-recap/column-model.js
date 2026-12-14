import { DOC, ELLIPSIS, FACT_STATE, HC_SCOPE_PREFIX, HINT_DEFAULT, MOD, NEWER, REWRITTEN, ROLES, STATUS } from "./constants.js";
import { bare, factsIn, linkLabel } from "./task-regions.js";

const RECENT = 3;
const PREVIEW_LENGTH = 220;

export function columnShown(node) {
  if (!node || node.hidden) return false;
  if (node.content?.mod === MOD && node.content.props?.role === ROLES.column) return true;
  const children = node.children ?? [];
  return node.type === "stack"
    ? columnShown(children.find((child) => child.id === node.active) ?? children[0])
    : children.some(columnShown);
}

export function columnFocus(focus, panes, spaces) {
  const tab = spaces.find((space) => space.id === focus?.space)?.tabs.find((each) => each.id === focus?.tab);
  const pane = panes.find((each) => each.pane === focus?.pane && each.tab === tab?.id);
  return { tab, pane };
}

export function columnRow(rows, tab, terminal) {
  const hasTerminal = (row) => row.lanes.some((lane) => lane.terminal === terminal);
  const native = rows.find((row) => row.tab === tab);
  if (native && hasTerminal(native)) return native;
  return rows.find((row) => row.tab.startsWith(HC_SCOPE_PREFIX) && hasTerminal(row))
    ?? native
    ?? rows.find(hasTerminal);
}

const textOf = (fact) => fact.text;
const isOpen = (fact) => fact.state === FACT_STATE.open;

function preview(text) {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  return chars.length > PREVIEW_LENGTH ? `${chars.slice(0, PREVIEW_LENGTH - 1).join("").trimEnd()}${ELLIPSIS}` : chars.join("");
}

function linesOf(task, region, pick = textOf) {
  if (bare(task)) return task.sections?.[region] ?? [];
  return factsIn(task, region).filter(isOpen).map(pick);
}

function sectionsOf(task) {
  if (!task) return [];
  const goal = factsIn(task, "goal").find(isOpen)?.text || task.sections?.goal || "";
  const done = task.sections?.done?.length ? task.sections.done : (task.facts ?? [])
    .filter((fact) => fact.section === DOC.done && isOpen(fact)).toSorted((a, b) => b.lastAt - a.lastAt).map(textOf);
  const decisions = bare(task) ? task.sections?.decisions ?? [] : factsIn(task, DOC.decisions)
    .filter((fact) => fact.closedWhy !== REWRITTEN).toSorted((a, b) => b.firstAt - a.firstAt).map(textOf);
  return [
    { key: DOC.needs, lines: linesOf(task, DOC.needs) },
    { key: "goal", lines: [goal] },
    { key: DOC.now, lines: linesOf(task, DOC.now) },
    { key: DOC.next, lines: linesOf(task, DOC.next) },
    { key: DOC.done, lines: done.slice(0, RECENT) },
    { key: DOC.decisions, lines: decisions.slice(0, RECENT) },
    { key: DOC.links, lines: linesOf(task, DOC.links, linkLabel) },
  ].map(({ key, lines }) => ({ key, lines: lines.map(preview).filter(Boolean) })).filter(({ lines }) => lines.length);
}

function recapSections(doc, terminal, lane) {
  if (doc.version === 1 && lane && doc.tasks?.length === 1) return sectionsOf(doc.tasks[0]);
  for (const group of doc.groups ?? []) {
    if (!group.lanes.includes(terminal) || group.task === null) continue;
    const sections = sectionsOf(doc.tasks?.find((task) => task.id === group.task));
    if (sections.length) return sections;
  }
  return [];
}

export function columnRecap(doc, terminal) {
  if (!doc) return null;
  const lane = doc.lanes?.find((each) => each.pane === terminal);
  return {
    tab: doc.tab, terminal, sections: recapSections(doc, terminal, lane), hint: lane?.compaction?.hint?.percent ?? doc.compactHint ?? null,
    lane: lane ? { name: lane.heading || lane.title || lane.agent, contextPercent: lane.contextPercent, status: lane.status } : null,
  };
}

function emptyOf(row, recap, source) {
  if (recap?.sections.length) return null;
  if (source?.daemon === "down" || source?.indexState === "missing" || source?.indexState === "unreadable") return "down";
  if (source?.indexState !== "ready") return "loading";
  if (!row) return "unfollowed";
  if (recap?.state === NEWER || recap?.state === "unreadable") return recap.state;
  return recap ? "noRecap" : "loading";
}

export function columnOf({ tab, pane }, rows, source) {
  if (!tab || !pane?.terminal) return { tab, empty: "noAgent" };
  const row = columnRow(rows, tab.id, pane.terminal);
  const recapTab = row?.tab ?? tab.id;
  const lane = row?.lanes.find((each) => each.terminal === pane.terminal);
  const snapshot = source?.recap;
  const recap = snapshot?.tab === recapTab && snapshot.terminal === pane.terminal ? snapshot : null;
  if (!pane.status && !pane.program?.agent && !lane && !recap?.lane) return { tab, empty: "noAgent" };
  const sections = row ? recap?.sections ?? [] : [];
  return {
    tab, recapTab, sections, empty: emptyOf(row, row ? recap : null, source), status: pane.status ?? lane?.status ?? recap?.lane?.status ?? STATUS.unknown,
    agent: pane.name || lane?.name || recap?.lane?.name || pane.title || pane.program?.name,
    context: lane?.contextPercent ?? recap?.lane?.contextPercent ?? null, hint: recap?.hint ?? row?.hintPercent ?? HINT_DEFAULT,
  };
}
