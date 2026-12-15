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

export function promptOf(raw) {
  const full = typeof raw === "string" ? raw.trim() : "";
  const chars = Array.from(full);
  const preview = chars.length > PROMPT_PREVIEW ? chars.slice(0, PROMPT_PREVIEW).join("").trimEnd() + ELLIPSIS : full;
  return { full, preview };
}

function structuredOf(task) {
  const sections = task.sections ?? {};
  return SECTIONS.map((key) => {
    const bullet = key !== "goal";
    const lines = texts(bullet ? sections[key] : [sections.goal]).map((text) => ({ text, bullet }));
    return { key, label: "", lines };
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

function sectionsOf(task) {
  if (!task) return [];
  const structured = structuredOf(task);
  if (structured.some((section) => section.lines.length)) return structured;
  const legacy = typeof task.markdown === "string" ? legacyOf(task.markdown) : [];
  if (legacy.length === SECTIONS.length && legacy.every((section, i) => section.key === SECTIONS[i] && !section.lines.length)) return structured;
  return legacy;
}

const withTask = (lanes, task) => ({ lanes, task: task ?? null, sections: sectionsOf(task) });

export function groupsOf(doc, lanes) {
  const tasks = doc.tasks;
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
