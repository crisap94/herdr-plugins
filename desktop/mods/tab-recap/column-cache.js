import { setShared, shared } from "herdr";
import { columnHasBody } from "./column-model.js";
import { SHARED } from "./constants.js";

const VERSION = 1;
const MAX_SCOPES = 12;
const MAX_BYTES = 200_000;

const string = (value) => typeof value === "string";
const optionalString = (value) => value === null || string(value);
const time = (value) => value === null || Number.isFinite(value);
const strings = (value) => Array.isArray(value) && value.every(string);
const list = (value, check) => Array.isArray(value) && value.every(check);

const note = (value) => string(value?.label) && time(value.at) && strings(value.details);
const web = (value) => value === null || string(value?.base) && optionalString(value.branch) && string(value.forge);
const prompt = (value) => string(value?.full) && string(value.preview) && optionalString(value.sender);
const lane = (value) => [value?.id, value?.name, value?.status, value?.agent].every(string) && prompt(value.prompt)
  && list(value.notes, note) && web(value.web) && optionalString(value.branch)
  && (value.stage === null || string(value.stage?.text))
  && (value.git === null || optionalString(value.git?.branch));
const line = (value) => string(value?.text) && typeof value.bullet === "boolean"
  && (value.selected === undefined || string(value.selected))
  && (value.fact === undefined || optionalString(value.fact));
const section = (value) => string(value?.key) && string(value.label) && list(value.lines, line);
const group = (value) => optionalString(value?.id) && optionalString(value.task) && list(value.lanes, lane) && list(value.sections, section);
const meta = (value) => Boolean(value) && time(value.at) && optionalString(value.backend)
  && value.writing === false && typeof value.legacy === "boolean"
  && (value.stale === null || optionalString(value.stale?.daemon) && optionalString(value.stale?.plugin));

function usable(recap) {
  return recap?.state === "ok" && recap.error === null && string(recap.tab) && meta(recap.meta) && list(recap.groups, group)
    && strings(recap.harness) && strings(recap.warnings) && columnHasBody(recap);
}

function read() {
  const raw = shared(SHARED.columnCache);
  if (raw?.version !== VERSION || !Array.isArray(raw.entries)) return [];
  return raw.entries.slice(0, MAX_SCOPES).filter((entry) => string(entry?.tab) && time(entry.revision) && usable(entry.recap));
}

function size(text) {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    bytes += code < 128 ? 1 : code < 2048 ? 2 : code < 65536 ? 3 : 4;
  }
  return bytes;
}

function visit(entries, entry) {
  const ordered = [entry, ...entries.filter((each) => each.recap.tab !== entry.recap.tab)].slice(0, MAX_SCOPES);
  while (size(JSON.stringify({ version: VERSION, entries: ordered })) > MAX_BYTES) {
    if (ordered.length === 1) return;
    ordered.pop();
  }
  setShared(SHARED.columnCache, { version: VERSION, entries: ordered });
}

export function cachedColumn(tab, scope = null) {
  const all = read();
  const at = all.findIndex((entry) => scope ? entry.recap.tab === scope : entry.tab === tab);
  if (at < 0) return null;
  const entry = all[at];
  if (at > 0 || entry.tab !== tab) visit(all, { ...entry, tab });
  return { recap: entry.recap, revision: entry.revision, ready: true, stale: false, writing: false, warnings: null, error: null };
}

const itemCount = (group) => group.sections.reduce((count, each) => count + each.lines.length, 0);

function covers(incoming, previous) {
  return previous.groups.every((group, i) => {
    const next = incoming.groups.find((each) => each.id !== null && each.id === group.id) ?? incoming.groups[i];
    return next && next.lanes.length >= group.lanes.length && itemCount(next) >= itemCount(group)
      && group.sections.every((part) => next.sections.some((each) => each.key === part.key && each.label === part.label && each.lines.length >= part.lines.length));
  }) && incoming.harness.length >= previous.harness.length;
}

function canReplace(entry, before) {
  if (!before) return true;
  const at = entry.recap.meta.at ?? -Infinity;
  const previousAt = before.recap.meta.at ?? -Infinity;
  return at > previousAt || at === previousAt && (entry.revision ?? -Infinity) > (before.revision ?? -Infinity) && covers(entry.recap, before.recap);
}

export function rememberColumn(tab, snapshot) {
  if (!tab || !snapshot?.ready || snapshot.stale || snapshot.writing || !usable(snapshot.recap)) return;
  const entries = read();
  const entry = { tab, revision: snapshot.revision, recap: snapshot.recap };
  if (canReplace(entry, entries.find((each) => each.recap.tab === entry.recap.tab))) visit(entries, entry);
}
