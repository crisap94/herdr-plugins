import { URL_IN_TEXT } from "./constants.js";

export const factsIn = (task, region) => (task.regions?.[region] ?? []).map((id) => (task.facts ?? []).find((f) => f.id === id)).filter(Boolean);
export const bare = (task) => (task.facts ?? []).length === 0;

export function linkLabel(f) {
  const text = (f.ref || f.text || "").replace(URL_IN_TEXT, "").trim();
  return text || f.spans?.[0]?.url || "";
}
