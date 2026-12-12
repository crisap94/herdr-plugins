import { exec, run } from "herdr";
import { api, tabRoute } from "./api.js";
import { compactBody, replyRoute, typingReason } from "./typing.js";
import { API, COMMANDS, HC_SCOPE_PREFIX, HTTP, PATHS, REASON, ROUTE, SAFE_TAB, SYSTEM, WEB_URL } from "./constants.js";
import { resolve } from "./env.js";

const filed = new Set();

export { resolve };

export const safe = (tab) => typeof tab === "string" && SAFE_TAB.test(tab);

const desk = async (args) => {
  const env = await resolve();
  return exec(env.bin, args).then((r) => r, () => ({ code: 1, stdout: "", stderr: "" }));
};

export async function ensureDaemon() {
  if (await api.probe()) return true;
  return (await desk([COMMANDS.ensure])).code === 0;
}

export async function refreshTab(tab) {
  if (!safe(tab)) return null;
  const sent = await api.post(`${tabRoute(tab)}${ROUTE.refresh}`);
  if (sent?.ok || (await api.probe())) return sent;
  return desk([COMMANDS.refresh, tab]);
}

export async function refreshAll(tabs) {
  for (const tab of tabs) await refreshTab(tab);
}

async function restartByCommands() {
  await desk([COMMANDS.stop]);
  await desk([COMMANDS.start]);
  return (await desk([COMMANDS.ensure])).code === 0;
}

export async function restartDaemon() {
  if (!(await api.probe()) || !api.has(API.feature.daemon)) return restartByCommands();
  const sent = await api.post(ROUTE.restart);
  if (sent?.ok) return true;
  if (await api.probe()) return true;
  return restartByCommands();
}

const markerPath = async (tab) => `${(await resolve()).dir}/${PATHS.marker}${encodeURIComponent(tab)}`;

export async function touchMarker(tab) {
  if (!safe(tab)) return;
  const leased = await api.post(`${tabRoute(tab)}${ROUTE.lease}`);
  if (leased && leased.status !== HTTP.tooMany) return;
  filed.add(tab);
  await exec(SYSTEM.touch, [await markerPath(tab)]).then(() => null, () => null);
}

export async function clearMarker(tab) {
  if (!safe(tab)) return;
  const released = await api.del(`${tabRoute(tab)}${ROUTE.lease}`);
  if (released && !filed.delete(tab)) return;
  filed.delete(tab);
  await exec(SYSTEM.rm, [SYSTEM.rmForce, await markerPath(tab)]).then(() => null, () => null);
}

export function jumpToLane(tab, terminal) {
  if (!safe(tab)) return;
  if (!tab.startsWith(HC_SCOPE_PREFIX)) run("tab.select", { id: tab });
  if (terminal) run("pane.focus", { terminal });
}

export function openLink(url) {
  if (typeof url === "string" && WEB_URL.test(url)) exec(SYSTEM.opener, [url]).then(() => null, () => null);
}

const outcome = (res) => {
  const reason = typingReason(res);
  return reason ? { ok: false, reason } : { ok: true };
};

export async function compactLane(tab, terminal, note) {
  if (!safe(tab) || typeof terminal !== "string" || !terminal) return { ok: false, reason: REASON.failed };
  return outcome(await api.post(ROUTE.compactions, compactBody(tab, terminal, note), true));
}

export async function replyToLane(tab, terminal, need, text) {
  if (!safe(tab) || typeof terminal !== "string" || !terminal || typeof need !== "string" || !need) return { ok: false, reason: REASON.failed };
  return outcome(await api.post(replyRoute(tab, need), { pane: terminal, text: text ?? "" }, true));
}
