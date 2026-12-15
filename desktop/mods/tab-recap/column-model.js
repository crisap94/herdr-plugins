import { groupsOf, promptOf, texts } from "./column-content.js";
import { DOC_VERSIONS, HC_SCOPE_PREFIX, MOD, NEWER, ROLES, STATUS, WRITING } from "./constants.js";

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
  const live = tab ? panes.filter((pane) => pane.tab === tab.id && pane.terminal) : [];
  const pane = live.find((each) => each.pane === focus?.pane || each.terminal === focus?.terminal);
  return { tab, live, pane };
}

const hasTerminal = (row, terminal) => terminal && row.lanes.some((lane) => lane.terminal === terminal);

export function columnTarget({ tab, pane, live }, rows) {
  if (!tab) return undefined;
  const native = rows.find((row) => row.tab === tab.id);
  if (native && hasTerminal(native, pane?.terminal)) return native;
  const standalone = rows.find((row) => row.tab.startsWith(HC_SCOPE_PREFIX) && hasTerminal(row, pane?.terminal));
  return standalone ?? native ?? rows.find((row) => hasTerminal(row, pane?.terminal))
    ?? live.map((each) => rows.find((row) => hasTerminal(row, each.terminal))).find(Boolean);
}

function laneOf(lane, pane) {
  return {
    id: lane.pane,
    name: lane.heading || lane.title || lane.pane,
    status: pane?.status ?? lane.status ?? STATUS.unknown,
    agent: lane.agent ?? "",
    fromScreen: lane.fromScreen === "yes",
    jump: pane?.pane ?? null,
    focused: false,
    prompt: promptOf(lane.lastPrompt),
    branch: lane.branch ?? "",
    context: lane.contextPercent ?? null,
    hint: lane.compaction?.hint ?? null,
    stage: lane.compaction?.stage ? { text: lane.compaction.stage.text } : null,
    git: lane.git ?? null,
    notes: Array.isArray(lane.notes) ? lane.notes.filter((note) => typeof note?.label === "string") : [],
    web: lane.web ?? null,
  };
}

function indexedLane(lane) {
  return { pane: lane.terminal, title: lane.name, agent: lane.agent, status: lane.status, contextPercent: lane.contextPercent };
}

function liveLane(pane) {
  return { pane: pane.terminal, title: pane.name || pane.title, agent: pane.app || pane.program?.name, branch: pane.branch };
}

export function columnRecap(doc) {
  if (typeof doc?.tab !== "string" || !Array.isArray(doc.lanes) || !Array.isArray(doc.tasks) || doc.lanes.some((lane) => typeof lane?.pane !== "string") || doc.tasks.some((task) => !task || typeof task !== "object")) return null;
  const groups = groupsOf(doc, doc.lanes).map(({ lanes, task, sections }) => ({
    lanes: lanes.map((lane) => laneOf(lane)),
    task: task?.name ?? (task ? "" : null),
    sections,
  }));
  const versions = doc.versions;
  return {
    tab: doc.tab,
    groups,
    state: "ok",
    meta: {
      at: doc.recapAt ?? null, backend: doc.backend ?? null, writing: doc.writing === WRITING,
      stale: versions?.stale === "yes" ? versions : null,
      legacy: doc.version === DOC_VERSIONS[0],
    },
    warnings: texts(doc.warnings),
    error: typeof doc.error === "string" ? doc.error : null,
    harness: texts(doc.claudeRecaps),
  };
}

export function columnSnapshot(tab, entry, previous, down) {
  if (!tab || !entry) return null;
  if (entry.state === "ok") {
    const recap = columnRecap(entry.doc);
    return recap?.tab === tab ? recap : { tab, state: "unreadable" };
  }
  if (down && entry.state === "missing" && previous?.tab === tab && previous.state === "ok") return previous;
  return { tab, state: entry.state };
}

const unavailable = (source) => source?.daemon === "down" || source?.indexState === "unreadable";
const haveSections = (groups) => groups.some((group) => group.sections.length > 0);

function emptyOf({ lanes, row, recap, source }) {
  if (!lanes) return "noAgent";
  if (recap?.state === NEWER || recap?.state === "unreadable") return recap.state;
  if (recap?.state === "ok" && (haveSections(recap.groups) || recap.harness.length || recap.meta.writing || recap.error)) return null;
  if (unavailable(source)) return null;
  if (!source || source.indexState === "loading") return "loading";
  if (source.indexState === "missing") return source.daemon === "running" ? "noIndex" : "loading";
  if (!row) return "unfollowed";
  if (!recap) return "loading";
  return "noRecap";
}

function liveGroups(groups, target, rows, row) {
  const byTerminal = new Map(target.live.map((pane) => [pane.terminal, pane]));
  const index = new Map(rows.flatMap((each) => each.lanes.map((lane) => [lane.terminal, lane])));
  const known = new Set(groups.flatMap((group) => group.lanes.map((lane) => lane.id)));
  const extras = (row?.lanes ?? []).filter((lane) => !known.has(lane.terminal)).map((lane) => {
    known.add(lane.terminal);
    return laneOf(indexedLane(lane), byTerminal.get(lane.terminal));
  });
  for (const pane of target.live) {
    const indexed = index.get(pane.terminal);
    if (!known.has(pane.terminal) && (pane.status || pane.program?.agent || indexed)) {
      extras.push(laneOf(indexed ? indexedLane(indexed) : liveLane(pane), pane));
    }
  }
  const result = groups.map((group) => ({
    ...group, lanes: group.lanes.map((lane) => {
      const pane = byTerminal.get(lane.id);
      return { ...lane, status: pane?.status ?? lane.status, jump: pane?.pane ?? null };
    }),
  }));
  if (extras.length && result.length === 1) result[0].lanes.push(...extras);
  else if (extras.length) result.push({ task: null, sections: [], lanes: extras });
  return result.map((group) => ({
    ...group, lanes: group.lanes.map((lane) => ({ ...lane, focused: lane.id === target.pane?.terminal })),
  }));
}

export function columnOf(target, rows, source) {
  const { tab } = target;
  const row = columnTarget(target, rows);
  const recapTab = row?.tab ?? null;
  const snapshot = source?.recap;
  const recap = recapTab && snapshot?.tab === recapTab ? snapshot : null;
  const ok = recap?.state === "ok" ? recap : null;
  const groups = liveGroups(ok?.groups ?? [], target, rows, row);
  const lanes = groups.reduce((count, group) => count + group.lanes.length, 0);
  const needs = groups.flatMap((group) => group.sections)
    .filter((section) => section.key === "needs").reduce((count, section) => count + section.lines.length, 0);
  return {
    tab, recapTab, groups, lanes, needs, empty: emptyOf({ lanes, row, recap, source }),
    meta: ok?.meta ?? null, error: ok?.error ?? null, harness: ok?.harness ?? [], warnings: ok?.warnings ?? [],
    notice: source?.daemon === "down" ? "down" : source?.indexState === "unreadable" ? "noIndexRead" : null,
  };
}
