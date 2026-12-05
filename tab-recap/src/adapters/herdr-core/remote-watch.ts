import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { parseTabId, type ScopeId } from '#src/recap/domain/ids.ts';
import type { SeenLane } from '#src/recap/domain/lane.ts';

export type RemoteChange = (tab: ScopeId) => void;

function signaturesOf(lanes: readonly SeenLane[]): ReadonlyMap<Text, Text> {
    const byTab = new Map<Text, string[]>();
    for (const lane of lanes) {
        byTab.set(lane.tabId, [...(byTab.get(lane.tabId) ?? []), `${lane.paneId}=${lane.status ?? ''}`]);
    }
    return new Map([...byTab].map(([tab, rows]) => [tab, textOf(rows.toSorted().join(' '))]));
}

export class RemoteLaneWatch {
    private known: ReadonlyMap<Text, Text> = new Map();
    private readonly listeners: RemoteChange[] = [];

    listen(listener: RemoteChange): void {
        this.listeners.push(listener);
        for (const tab of this.known.keys()) {
            const parsed = parseTabId(tab);
            if (parsed.kind === 'ok') { listener(parsed.value); }
        }
    }

    update(lanes: readonly SeenLane[]): void {
        const next = signaturesOf(lanes);
        const tabs = new Set([...this.known.keys(), ...next.keys()]);
        const changed = [...tabs].filter((tab) => this.known.get(tab) !== next.get(tab));
        this.known = next;
        for (const tab of changed) {
            const parsed = parseTabId(tab);
            if (parsed.kind === 'ok') {
                this.listeners.forEach((listener) => { listener(parsed.value); });
            }
        }
    }
}
