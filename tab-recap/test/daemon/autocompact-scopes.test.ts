import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runningOf, sourcePathOf, type DeciderPort, type LegacySessionReader as SessionReader } from '@stateforge-labs/session-ledger';
import { wireAutocompact } from '#src/daemon/autocompact.ts';
import type { Settings } from '#src/daemon/config.ts';
import type { TabRecaps } from '#src/engine/tab-recaps.ts';
import type { Informer } from '#src/recap/application/informer.ts';
import { LaneClaims } from '#src/recap/application/lane-claims.ts';
import type { LaneContexts } from '#src/recap/application/lane-contexts.ts';
import type { LaneRecent } from '#src/recap/application/lane-recent.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import { registryWith } from '#test/fakes/transcript-registry.ts';
import { decidedOf, textOf } from '#test/fakes/decider-fixtures.ts';
import { policyOf, tuningOf } from '#test/fakes/settings-readers.ts';
import { SAFE, candidateFor } from '#test/autocompact-world.ts';
import { agentKind, tabId } from '#test/support/ids.ts';
import { SESSION_X, TERMINAL_LANE, askOf, scopeWorld, scopesOn } from '#test/unify/scope-world.ts';

const reader: SessionReader = {
    agent: agentKind('claude'),
    locate: () => Promise.resolve({ kind: 'located', source: sourcePathOf('transcript') }),
    read: () => Promise.reject(new Error('not read here')),
    latestPrompt: () => Promise.reject(new Error('not read here')),
    inFlight: { kind: 'supported', split: { kind: 'foreground-only', why: 'codex-cells' }, read: () => Promise.resolve({ kind: 'in-flight', count: runningOf(0), background: [] }) },
};

test('autocompact reads a view through its session scopes even when handed the raw store: the scope\'s recap is ready and its history reaches the decider', async () => {
    const world = scopeWorld(scopesOn({ name: 'autocompact-scopes' }));
    try {
        const lane = world.lane(TERMINAL_LANE);
        world.say(SESSION_X, askOf('decide', 2));
        await world.turn(TERMINAL_LANE, [lane]);
        const [asked, refreshed, flushed]: [string[], string[], string[]] = [[], [], []];
        const decider: DeciderPort = { label: textOf('fake'), ask: (input) => { asked.push(String(input)); return Promise.resolve(decidedOf(SAFE)); } };
        const watch = wireAutocompact({
            config: (): Settings => ({ autocompact: { ...policyOf(() => undefined), mode: 'on' }, tuning: tuningOf(() => undefined) }) as unknown as Settings,
            awaiting: () => Promise.resolve({ kind: 'clear' }), store: world.store, claims: new LaneClaims(),
            transcripts: registryWith({ claude: reader }),
            contexts: { of: () => ({ tokens: 620_000, window: 1_000_000, source: 'observed' }) } as unknown as LaneContexts,
            recent: { of: () => Promise.resolve([]) } as unknown as LaneRecent,
            recaps: {
                refresh: (tab): Promise<void> => { refreshed.push(String(tab)); return Promise.resolve(); },
                flush: (tab): Promise<void> => { flushed.push(String(tab)); return Promise.resolve(); },
            } satisfies Pick<TabRecaps, 'refresh' | 'flush'>,
            informer: { current: { ...emptyBoard(), lanes: new Map([[lane.pane, lane]]) } } as unknown as Informer, decider: () => decider,
            events: { lane: () => undefined, inWorkspace: () => undefined }, log: () => undefined,
        });
        await watch.consider(candidateFor(lane));
        assert.deepEqual(flushed, [tabId(TERMINAL_LANE.tab)]);
        assert.deepEqual(refreshed, [], 'the scope\'s recap counts as the view\'s, so no refresh is forced');
        assert.equal(asked.length, 1);
        const state = JSON.parse(asked[0] ?? '{}') as { readonly open_work?: readonly { readonly text: string }[] };
        assert.equal(state.open_work?.length, 2, 'the decider sees the scope\'s open work for the pane');
    } finally {
        world.done();
    }
});
