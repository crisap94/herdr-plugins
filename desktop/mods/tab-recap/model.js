import { agents, panes, spaces } from "herdr";
import { HC_SCOPE_PREFIX, STATUS, STATUS_ORDER } from "./constants.js";
import { sessionName } from "./naming.js";

export function liveTabs(all = spaces()) {
  return all.flatMap((space) => space.tabs.map((tab) => ({ id: tab.id, name: tab.name, space: space.name, spaceId: space.id, status: tab.status })));
}

const titleOf = (tab) => agents().find((a) => a.tab === tab)?.title ?? "";
const NO_TASKS = () => null;

export function tabRows(index, tasksOf = NO_TASKS) {
  const byTab = new Map(index.map((r) => [r.tab, r]));
  const live = liveTabs();
  const liveIds = new Set(live.map((t) => t.id));
  const appPanes = panes();
  const filed = new Set(appPanes.filter((p) => liveIds.has(p.tab) && byTab.get(p.tab)?.lanes.some((lane) => lane.terminal === p.terminal)).map((p) => p.terminal));
  const standaloneRows = index.filter((row) => row.tab.startsWith(HC_SCOPE_PREFIX) && row.lanes.some((lane) => !filed.has(lane.terminal)));
  const unfiled = new Set(standaloneRows.flatMap((row) => row.lanes.map((lane) => lane.terminal)));
  const tabs = live.filter((t) => {
    if (byTab.has(t.id)) return true;
    if (t.status === null) return false;
    const agentPanes = appPanes.filter((p) => p.tab === t.id && (p.status || p.program?.agent || unfiled.has(p.terminal)));
    return agentPanes.length === 0 || agentPanes.some((p) => !unfiled.has(p.terminal));
  });
  const standalone = standaloneRows.map((row) => ({ id: row.tab, name: row.lanes[0].name, space: "", spaceId: "", status: null }));
  return [...tabs, ...standalone].map((t) => {
    const row = byTab.get(t.id);
    const title = titleOf(t.id) || (t.id.startsWith(HC_SCOPE_PREFIX) ? t.name : "");
    return {
      id: t.id, label: t.name, name: sessionName({ tasks: tasksOf(t.id), topic: row?.name, agentTitle: title, label: t.name, id: t.id }), space: t.space, spaceId: t.spaceId, status: t.status ?? (STATUS_ORDER.includes(row?.status) ? row.status : STATUS.idle),
      headline: row?.headline || title, soft: !row?.headline, needs: row?.needs ?? 0, waitingSince: row?.waitingSince ?? null,
      recapAt: row?.recapAt ?? null, at: row?.at ?? 0, writing: row?.writing ?? "", contextPercent: row?.contextPercent ?? null,
      hintPercent: row?.hintPercent ?? null, laneCount: row?.laneCount ?? 0, lanes: row?.lanes ?? [], hasRow: Boolean(row),
    };
  });
}

export function laneStatus(lane) {
  return agents().find((a) => a.address === lane.pane)?.status ?? lane.status;
}
