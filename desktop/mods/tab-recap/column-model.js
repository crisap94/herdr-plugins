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

export function columnFocus(focus, panes, spaces, previous = null, agents = []) {
  const active = spaces.find((space) => space.active)?.tabs.find((tab) => tab.active);
  const tabs = spaces.flatMap((space) => space.tabs);
  const explicit = focus?.pane ? panes.find((pane) => pane.pane === focus.pane) : null;
  const address = explicit?.terminal ?? focus?.terminal ?? focus?.shown ?? focus?.agent;
  const terminal = address ? panes.find((pane) => pane.terminal === address) : null;
  const agent = address ? agents.find((each) => each.address === address) : null;
  const tab = [explicit?.tab, terminal?.tab, agent?.tab, active?.id, focus?.tab, previous]
    .flatMap((id) => tabs.find((each) => each.id === id) ?? []).at(0);
  const live = tab ? panes.filter((pane) => pane.tab === tab.id && pane.terminal) : [];
  for (const each of agents) {
    if (each.tab === tab?.id && !live.some((pane) => pane.terminal === each.address)) {
      live.push({ ...each, terminal: each.address, name: each.pane_name });
    }
  }
  const pane = live.find((each) => each.pane === explicit?.pane || each.terminal === address)
    ?? live.find((each) => each.focused);
  return { tab, live, pane };
}

const hasTerminal = (row, terminal) => terminal && (row.tab === `${HC_SCOPE_PREFIX}${terminal}` || row.lanes.some((lane) => lane.terminal === terminal));

function terminalRow(rows, terminal, native) {
  if (!terminal) return undefined;
  if (native && hasTerminal(native, terminal)) return native;
  return rows.find((row) => row.tab === `${HC_SCOPE_PREFIX}${terminal}`)
    ?? rows.find((row) => row.tab.startsWith(HC_SCOPE_PREFIX) && hasTerminal(row, terminal))
    ?? rows.find((row) => hasTerminal(row, terminal));
}

export function columnTarget({ tab, pane, live }, rows) {
  if (!tab) return undefined;
  const native = rows.find((row) => row.tab === tab.id);
  return terminalRow(rows, pane?.terminal, native)
    ?? live.map((each) => terminalRow(rows, each.terminal, native)).find(Boolean)
    ?? native;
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
    id: task?.id ?? null,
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

const haveSections = (groups) => groups.some((group) => group.sections.length > 0);
const hasItems = (recap) => recap.groups.some((group) => group.sections.some((section) => section.lines.length > 0));
export const hasBody = (recap) => recap?.state === "ok" && (hasItems(recap) || recap.harness.length > 0);
const complete = (doc) => doc.tasks.every((task) => task.sections == null
  ? typeof task.markdown === "string" && Boolean(task.markdown.trim())
  : typeof task.sections.goal === "string" && ["now", "needs", "done", "decisions", "next", "links"].every((key) => Array.isArray(task.sections[key])));
const recapText = (recap) => JSON.stringify([recap.groups.map((group) => group.sections), recap.harness]);
const unavailable = (source) => source?.daemon === "down" || source?.indexState === "unreadable";

export function columnSnapshot(scope, entry, previous) {
  const same = previous?.recap?.tab === scope ? previous.recap : null;
  const revision = Number.isFinite(entry?.doc?.at) ? entry.doc.at : null;
  const candidate = entry?.state === "ok" ? columnRecap(entry.doc) : null;
  const valid = candidate?.tab === scope;
  const incoming = valid ? candidate : entry ? { tab: scope, state: entry.state === "ok" ? "unreadable" : entry.state } : null;
  const writing = valid && candidate.meta.writing;
  const oldRevision = previous?.revision ?? null;
  if (!hasBody(same)) return { recap: incoming, revision, stale: false, writing };
  const older = same.meta.at !== null && (incoming?.meta?.at == null || incoming.meta.at < same.meta.at);
  if (!hasBody(incoming) || writing || incoming.error || older || !complete(entry.doc) || (hasItems(same) && !hasItems(incoming))) {
    const recap = !older && valid && (candidate.error || candidate.warnings.length)
      ? { ...same, error: candidate.error, warnings: candidate.warnings }
      : same;
    return { recap, revision: oldRevision, stale: !writing, writing };
  }
  if (incoming.meta.at === same.meta.at && (revision === null || (oldRevision !== null && revision <= oldRevision))) {
    if (recapText(incoming) !== recapText(same)) return { recap: same, revision: oldRevision, stale: true, writing };
    return { recap: incoming, revision: oldRevision ?? revision, stale: false, writing };
  }
  return { recap: incoming, revision, stale: false, writing };
}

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
    if (!known.has(pane.terminal) && (pane.status || pane.program?.agent || indexed || rows.some((each) => each.tab === `${HC_SCOPE_PREFIX}${pane.terminal}`))) {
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
  else if (extras.length) result.push({ id: null, task: null, sections: [], lanes: extras });
  return result.map((group) => ({
    ...group, lanes: group.lanes.map((lane) => ({ ...lane, focused: lane.id === target.pane?.terminal })),
  }));
}

export function columnOf(target, rows, source) {
  const { tab } = target;
  const selected = source?.tabs?.find((entry) => entry.tab === tab?.id);
  const row = selected ? rows.find((each) => each.tab === selected.scope) : columnTarget(target, rows);
  const recapTab = row?.tab ?? (hasBody(selected?.recap) ? selected.scope : null);
  const recap = recapTab ? selected?.recap ?? (source?.recap?.tab === recapTab ? source.recap : null) : null;
  const ok = recap?.state === "ok" ? recap : null;
  const groups = liveGroups(ok?.groups ?? [], target, rows, row);
  const lanes = groups.reduce((count, group) => count + group.lanes.length, 0);
  const needs = groups.flatMap((group) => group.sections)
    .filter((section) => section.key === "needs").reduce((count, section) => count + section.lines.length, 0);
  return {
    tab, recapTab, groups, lanes, needs, empty: emptyOf({ lanes, row, recap, source }),
    meta: ok ? { ...ok.meta, writing: selected?.writing ?? ok.meta.writing } : null,
    error: ok?.error ?? null, harness: ok?.harness ?? [], warnings: ok?.warnings ?? [],
    stale: hasBody(ok) && (selected?.stale || unavailable(source) || source?.indexState === "missing" || !row),
    notice: hasBody(ok) ? null : source?.daemon === "down" ? "down" : source?.indexState === "unreadable" ? "noIndexRead" : null,
  };
}
