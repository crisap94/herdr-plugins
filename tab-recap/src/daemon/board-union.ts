import { allHiddenOf, emptyBoard, enabledOf, seededOf, type Board } from '#src/recap/domain/board.ts';
import type { HostedId } from '#src/ports/recap-host.ts';
import type { Observation } from '#src/recap/domain/fold.ts';
import { parsePaneId, parseTabId, type ScopeId, type SessionKey } from '#src/recap/domain/ids.ts';
import type { Presence } from '#src/recap/domain/presence.ts';

export function holdsPane(board: Board, pane: SessionKey): Presence {
    return board.lanes.has(pane) || board.closing.has(pane) || [...board.columns.values()].some((placed) => placed.pane === pane) ? 'present' : 'absent';
}

export function holdsTab(board: Board, tab: ScopeId): Presence {
    return board.columns.has(tab) || board.opening.has(tab) || [...board.lanes.values()].some((lane) => lane.tab === tab) ? 'present' : 'absent';
}

const mergedMap = <K, V>(maps: readonly ReadonlyMap<K, V>[]): ReadonlyMap<K, V> => new Map(maps.flatMap((map) => [...map]));

const mergedSet = <T>(sets: readonly ReadonlySet<T>[]): ReadonlySet<T> => new Set(sets.flatMap((set) => [...set]));

export function unionOf(boards: readonly Board[]): Board {
    const [first] = boards;
    if (first === undefined) {
        return emptyBoard();
    }
    if (boards.length === 1) {
        return first;
    }
    const persisted = boards.flatMap((board) => (board.persisted === null ? [] : [board.persisted]));
    return {
        lanes: mergedMap(boards.map((board) => board.lanes)),
        columns: mergedMap(boards.map((board) => board.columns)),
        closing: mergedMap(boards.map((board) => board.closing)),
        opening: mergedSet(boards.map((board) => board.opening)),
        reopens: mergedMap(boards.map((board) => board.reopens)),
        givenUp: mergedMap(boards.map((board) => board.givenUp)),
        widths: mergedMap(boards.map((board) => board.widths)),
        focused: boards.find((board) => board.focused !== null)?.focused ?? null,
        enabled: enabledOf(first.enabled),
        seeded: seededOf(boards.every((board) => board.seeded)),
        hidden: mergedSet(boards.map((board) => board.hidden)),
        allHidden: allHiddenOf(first.allHidden),
        shown: mergedSet(boards.map((board) => board.shown)),
        persisted: persisted.length === 0 ? null : persisted.flat(),
    };
}

export function idsOf(observation: Observation): readonly HostedId[] {
    if (observation.kind === 'detected') {
        const tab = parseTabId(observation.lane.tabId);
        const pane = parsePaneId(observation.lane.paneId);
        return [...(tab.kind === 'ok' ? [tab.value] : []), ...(pane.kind === 'ok' ? [pane.value] : [])];
    }
    if (observation.kind === 'visibility') {
        return observation.target === 'all' ? [] : [observation.target.tab];
    }
    return [...('tab' in observation ? [observation.tab] : []), ...('pane' in observation ? [observation.pane] : [])];
}
