import { ELLIPSIS } from "./constants.js";

const SECTIONS = ["goal", "now", "needs", "done", "decisions", "next", "links"];
const LEGACY_HEADINGS = new Map([
  ["goal", "goal"], ["objetivo", "goal"], ["now", "now"], ["ahora", "now"],
  ["needs you", "needs"], ["te necesita", "needs"], ["waiting on you", "needs"], ["esperando tu respuesta", "needs"],
  ["done", "done"], ["hecho", "done"], ["decisions", "decisions"], ["decisiones", "decisions"],
  ["next", "next"], ["siguiente", "next"], ["próximos pasos", "next"],
  ["links", "links"], ["enlaces", "links"], ["key refs", "links"], ["referencias clave", "links"],
]);

const PROMPT_PREVIEW = 160;
export const COLUMN_DASH = "—";
const HEADING = /^#{1,6}\s+(.+)$/;
const BULLET = /^\s*[-*+]\s+(.+)$/;

export const texts = (value) => Array.isArray(value) ? value.filter((each) => typeof each === "string" && each.trim()) : [];

const HC_MESSAGE = /^<hc\b[^>]*\bfrom="([^"]+)"[^>]*>([\s\S]*)<\/hc>$/;
const PASTED = /^<pasted_content id="([^"\s<>]+)">\s*([\s\S]*?)\s*<\/pasted_content(?: id="\1")?>$/;
const MARKDOWN_ESCAPE = /\\([!-/:-@\[-`{-~])/g;
const HOME_PATH = /(?:\/(?:home|Users)\/[^/\s]+|\/root)(?=\/)|[A-Za-z]:\\Users\\[^\\\s]+(?=\\)/g;

export const unescapeMarkdown = (text) => text.replace(MARKDOWN_ESCAPE, "$1");
export const localPaths = (text) => text.replace(HOME_PATH, "~");

export function promptOf(raw) {
  const text = typeof raw === "string" ? raw.trim() : "";
  const pasted = PASTED.exec(text)?.[2]?.trim() ?? text;
  const hc = HC_MESSAGE.exec(pasted);
  const sender = hc?.[1]?.split(/\s+/)[0].split("/").at(-1) ?? null;
  const full = localPaths((hc?.[2] ?? pasted).trim());
  const chars = Array.from(full);
  const preview = chars.length > PROMPT_PREVIEW ? chars.slice(0, PROMPT_PREVIEW).join("").trimEnd() + ELLIPSIS : full;
  return { full, preview, sender };
}

const normalized = (text) => unescapeMarkdown(text).replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").replace(/[*`]+/g, "").replace(/\s+/g, " ").trim();

function candidatesOf(task, key) {
  const facts = (Array.isArray(task.facts) ? task.facts : []).filter((fact) => fact?.section === key && typeof fact.text === "string");
  const byId = new Map(facts.map((fact) => [fact.id, fact]));
  const region = task.regions?.[key];
  const preferred = Array.isArray(region)
    ? region.flatMap((id) => byId.get(id) ?? [])
    : facts.filter((fact) => fact.state === "open").sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));
  const first = new Set(preferred);
  return [...new Set([...preferred, ...facts])].map((fact) => ({ fact, normalized: normalized(fact.text), preferred: first.has(fact) }));
}

function selectedLines(task, key, selected, bullet) {
  const remaining = candidatesOf(task, key);
  return selected.map((line) => {
    const shown = normalized(line);
    const clipped = /(?:…|\.\.\.)$/.test(shown);
    const prefix = shown.replace(/(?:…|\.\.\.)$/, "").trimEnd();
    const exact = remaining.findIndex((fact) => fact.normalized === shown);
    const longer = clipped && prefix ? remaining.filter((fact) => fact.normalized.startsWith(prefix) && fact.normalized.length > prefix.length) : [];
    const best = longer.find((fact) => fact.preferred) ?? (longer.length === 1 ? longer[0] : null);
    const match = exact >= 0 ? exact : best ? remaining.indexOf(best) : -1;
    const chosen = match >= 0 ? remaining.splice(match, 1)[0].fact : null;
    return { text: clipped && chosen && normalized(chosen.text).length > shown.length ? chosen.text : line, selected: line, fact: chosen?.id ?? null, bullet };
  });
}

function structuredOf(task) {
  const sections = task.sections ?? {};
  return SECTIONS.map((key) => {
    const bullet = key !== "goal";
    return { key, label: "", lines: selectedLines(task, key, texts(bullet ? sections[key] : [sections.goal]), bullet) };
  });
}

function legacyOf(markdown) {
  const sections = [];
  let entry = { key: "", label: "", lines: [] };
  for (const raw of markdown.split("\n")) {
    const heading = HEADING.exec(raw);
    if (heading) {
      if (entry.label || entry.lines.length) sections.push(entry);
      const label = heading[1].trim();
      entry = { key: LEGACY_HEADINGS.get(label.toLowerCase()) ?? "", label, lines: [] };
    } else if (raw.trim() && raw.trim() !== COLUMN_DASH) {
      const bullet = BULLET.exec(raw);
      entry.lines.push({ text: bullet ? bullet[1] : raw.trim(), bullet: Boolean(bullet) });
    }
  }
  if (entry.label || entry.lines.length) sections.push(entry);
  return sections;
}

function sectionsOf(task, completed) {
  if (!task) return [];
  const structured = structuredOf(task);
  if (structured.some((section) => section.lines.length)) return structured;
  const legacy = typeof task.markdown === "string" ? legacyOf(task.markdown) : [];
  if (completed && !legacy.length && typeof task.sections?.goal === "string" && SECTIONS.slice(1).every((key) => Array.isArray(task.sections[key]))) return structured;
  if (legacy.length === SECTIONS.length && legacy.every((section, i) => section.key === SECTIONS[i] && !section.lines.length)) return structured;
  return legacy;
}

export function groupsOf(doc, lanes) {
  const tasks = doc.tasks;
  const completed = Number.isFinite(doc.recapAt);
  const withTask = (members, task) => ({ lanes: members, task: task ?? null, sections: sectionsOf(task, completed) });
  if (tasks.length <= 1) return [withTask(lanes, tasks[0])];
  if (!Array.isArray(doc.groups) || !doc.groups.length) {
    return [withTask(lanes, null), ...tasks.map((task) => withTask([], task))];
  }
  const published = doc.groups;
  const groups = published.flatMap((group) => {
    if (!Array.isArray(group?.lanes)) return [];
    const members = lanes.filter((lane) => group.lanes.includes(lane.pane));
    const task = tasks.find((each) => each.id === group.task);
    return members.length ? [withTask(members, task)] : [];
  });
  return groups.length === 1 ? [{ ...groups[0], lanes }] : groups.length ? groups : [withTask(lanes, null)];
}
