import { createReceiver, type Followed } from '#src/adapters/hooks/receiver.ts';
import type { AgentRoute } from '#src/adapters/hooks/agent-route.ts';
import { startHookEndpoint } from '#src/adapters/hooks/endpoint.ts';
import { feedModeOf, promptFeedOf } from '#src/adapters/hooks/prompt-feed.ts';
import { createRebind } from '#src/adapters/hooks/rebind.ts';
import { createTurnEnds } from '#src/adapters/hooks/turn-ends.ts';
import { parseLine, type Running, type SlotContext } from '#src/daemon/slots.ts';
import { must, parseCount, type Count } from '@stateforge-labs/session-ledger';
import type { Board } from '#src/recap/domain/board.ts';
import { lanesOf } from '#src/recap/domain/board.ts';
import { parseFsPath } from '#src/recap/domain/fs-path.ts';
import type { SessionId } from '#src/recap/domain/ids.ts';
import type { HookHarness } from '#src/wire/hooks/contract.ts';
import { hooksSocketPath } from '#src/wire/paths.ts';
import { socketPathMax } from '#src/host/bun-host.mjs';

const followedOf = (board: Board, harness: HookHarness, session: SessionId): Followed | null => {
    for (const lane of board.lanes.values()) {
        if (lane.session === session && lane.agent === harness) {
            return { tab: lane.tab, pane: lane.pane, lane };
        }
    }
    return null;
};

const NOT_RUNNING: Running = { stop: (): void => undefined };

export async function startHooks(context: SlotContext, agentTools: AgentRoute | null = null, socketMax: Count = must(parseCount(socketPathMax()))): Promise<Running> {
    const bytes = Buffer.byteLength(hooksSocketPath(context.root));
    if (bytes > socketMax) {
        context.log(parseLine(`hook endpoint not started: socket path too long (${bytes} bytes)`));
        return NOT_RUNNING;
    }
    const turnEnds = createTurnEnds(context.clock);
    const receiver = createReceiver({
        followed: (harness, session): Followed | null => followedOf(context.board(), harness, session),
        lanesOf: (tab) => lanesOf(context.board(), tab),
        observe: context.observe,
        recaps: context.recaps,
        engine: context.engine,
        targets: { targetOf: (tab, lane) => context.store.scopes.targetOf(tab, lane) },
        turnEnds,
        preCompacts: context.preCompacts,
        claimIdle: context.claimIdle,
        restoreMode: () => (context.setting('TAB_RECAP_HOOKS_RESTORE') === 'off' ? 'off' : 'on'),
        feed: promptFeedOf(context),
        feedMode: () => feedModeOf(context.setting('TAB_RECAP_HOOKS_FEED'), context.setting('TAB_RECAP_AGENT_TOOLS')),
        rebindMode: () => (context.setting('TAB_RECAP_HOOKS_REBIND') === 'on' ? 'on' : 'off'),
        rebind: createRebind({ snapshot: () => context.fleet.snapshot(), observe: context.observe, log: context.log }),
        clock: context.clock,
        log: context.log,
    });
    const unsubscribe = context.statuses((event) => {
        turnEnds.noteStatus(event, context.board());
    });
    try {
        const endpoint = await startHookEndpoint({
            socketPath: must(parseFsPath(hooksSocketPath(context.root))),
            receiver,
            log: context.log,
            agentTools,
        });
        return {
            stop: async (): Promise<void> => {
                unsubscribe();
                await endpoint?.stop();
            },
        };
    } catch (error) {
        unsubscribe();
        throw error;
    }
}
