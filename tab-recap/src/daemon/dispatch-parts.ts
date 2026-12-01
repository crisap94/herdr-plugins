import type { Store } from '#src/adapters/db/database.ts';
import type { Fleet } from '#src/ports/fleet.ts';
import type { SafePointWatch } from '@stateforge-labs/session-ledger';
import { candidateOf } from './autocompact.ts';
import { LaneDispatch } from '#src/recap/application/dispatch.ts';
import type { Sharing } from '#src/recap/application/dispatch.ts';
import { Informer, type Blindness, type InformerHooks } from '#src/recap/application/informer.ts';
import type { Intent } from '#src/recap/domain/intent.ts';
import type { SessionKey } from '#src/recap/domain/ids.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import { duration, textOf, type Clock } from '@stateforge-labs/session-ledger';
import { boundedBy } from './bounded.ts';
import { INTENT_MS } from './timing.ts';
import type { LaneEvents } from '#src/recap/application/lane-events.ts';
import type { LaneContexts } from '#src/recap/application/lane-contexts.ts';
import type { LaneWebs } from '#src/recap/application/lane-webs.ts';
import { LivePrompts } from '#src/recap/application/live-prompts.ts';
import type { TabRecaps } from '#src/engine/tab-recaps.ts';
import type { Board } from '#src/recap/domain/board.ts';
import type { Observation } from '#src/recap/domain/fold.ts';
import type { Sizing } from '#src/recap/domain/layout.ts';
import type { ClosedLaneDays } from '#src/recap/domain/retention.ts';
import type { Text } from '@stateforge-labs/session-ledger';
import type { TranscriptRegistry } from '@stateforge-labs/session-ledger';
import { loadSettings } from './config.ts';

export interface Box {
    informer: Informer | null;
    autocompact: SafePointWatch | null;
}

export interface SharedDispatchParts {
    readonly recaps: Pick<TabRecaps, 'turnEnded' | 'flush'>;
    readonly transcripts: TranscriptRegistry;
    readonly webs: LaneWebs;
    readonly contexts: LaneContexts;
    readonly events: LaneEvents;
    readonly sharing: () => Sharing;
}

export interface DispatchParts extends SharedDispatchParts {
    readonly fleet: Fleet;
    readonly store: Store;
}

export function dispatchFor(box: Box, parts: DispatchParts, log: (line: Text) => void): LaneDispatch {
    return new LaneDispatch({
        columns: parts.fleet, views: parts.store.views, visibility: parts.store.visibility, recaps: parts.recaps, log, prompts: new LivePrompts(parts.transcripts), webs: parts.webs, contexts: parts.contexts,
        closures: parts.store.closedLanes, retirements: parts.store.retention, closedDays: (): ClosedLaneDays => parts.store.closedDays, events: parts.events, sharing: parts.sharing,
        sizing: (): Sizing => loadSettings().sizing,
        board: (): Board => {
            if (box.informer === null) {
                throw new Error('dispatch before the informer exists');
            }
            return box.informer.current;
        },
        feedback: (observation: Observation): void => { box.informer?.push(observation); },
        settled: (lane): void => { const found = candidateOf(lane); if (found !== null) void box.autocompact?.consider(found); },
    });
}

export type HostHooks = Pick<InformerHooks, 'onStatus' | 'onPaneTokens' | 'sessionIdentity'>;

export interface HostInformerParts {
    readonly shared: SharedDispatchParts;
    readonly clock: Clock;
    readonly hooks: HostHooks;
    readonly beat: (board: () => Board) => () => void;
    readonly autocompact: () => SafePointWatch | null;
    readonly reported: (pane: SessionKey, fleet: Fleet) => void;
}

export function hostInformerOf(parts: HostInformerParts, log: (line: Text) => void): (fleet: Fleet, store: Store) => Informer {
    return (fleet, store) => {
        const box: Box = { informer: null, autocompact: parts.autocompact() };
        const dispatch = dispatchFor(box, { ...parts.shared, fleet, store }, log);
        const informer = new Informer(fleet, parts.clock, loadSettings().policy, {
            ...parts.hooks,
            onPaneTokens: (pane, tokens): void => { parts.reported(pane, fleet); parts.hooks.onPaneTokens?.(pane, tokens); },
            onIntents: async (intents: readonly Intent[]): Promise<void> => {
                for (const intent of intents) {
                    if (box.informer?.stopped === 'present') {
                        return;
                    }
                    if (await boundedBy(dispatch.send(intent), duration(INTENT_MS)) === 'timeout') {
                        log(textOf(`intent ${intent.kind} took more than ${INTENT_MS / 1000} s: moving on`));
                    }
                    await new Promise<void>((resolve) => { setImmediate(resolve); });
                }
            },
            onBlind: (blindness: Blindness): void => { log(textOf(`blind at ${blindness.at}: ${blindness.saying}`)); },
            onUnknownKind: (): void => { },
            onBeat: parts.beat((): Board => box.informer?.current ?? emptyBoard()),
        });
        box.informer = informer;
        return informer;
    };
}
