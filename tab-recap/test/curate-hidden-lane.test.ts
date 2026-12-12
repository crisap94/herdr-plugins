import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createEngine, grewOf, instant, UNREAD, type Chunk, type Engine, type HeldRun, type Text } from '@stateforge-labs/session-ledger';
import { createEngineWorld, duration, followed, key, session, text as textOf, type Behaviour, type CuratedAnswer, type EngineWorld, type WrittenAnswer } from '@stateforge-labs/session-ledger/testkit';
import { daemonCommands } from '#src/daemon/commands/index.ts';
import type { CommandDeps } from '#src/daemon/commands/deps.ts';
import type { DaemonCore, Wired } from '#src/daemon/wired.ts';
import type { DaemonApiPort } from '#src/ports/daemon-commands.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import { memoryStore } from '#test/db/support.ts';
import { tabId } from '#test/support/ids.ts';
import { viewRecord } from '#test/support/tab-view-records.ts';
import { newIdOf } from '#src/daemon/wired.ts';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { curationOf } from '#src/daemon/curate.ts';
import { wireEngine } from '#src/daemon/engine-wire.ts';
import { EventStream } from '#src/recap/application/lane-events.ts';
import { must, parseText, type Curated, type Curators } from '@stateforge-labs/session-ledger';
import { NO_REPOS } from '#test/support.ts';
import { overlay } from '#test/support/env-overlay.ts';
import { scratchDir } from '#test/db/support.ts';
import { SCOPE_X, SESSION_X, TERMINAL_LANE, askOf, scopeWorld, scopesOn } from '#test/unify/scope-world.ts';

const TAB = tabId('w1:t1');
const LANE = key('w1:p1');
const AT = instant(1_700_000_000_000);

const SPEAKS: Behaviour<Chunk> = {
    kind: 'answer',
    value: { kind: 'chunk', entries: [{ role: 'user', text: textOf('open work') }], title: null, lastPrompt: null, harnessRecap: null, notes: [], position: UNREAD, grew: grewOf(true) },
};
const WRITES: Behaviour<WrittenAnswer> = { kind: 'answer', value: { kind: 'written', text: JSON.stringify({ ops: [{ op: 'add', section: 'now', text: 'open work', why: null, ref: null, at: null, agent: null }] }), costUsd: 0 } };
const STORY: Behaviour<CuratedAnswer> = { kind: 'answer', value: { kind: 'curated', text: textOf('{"story":"the work goes on"}') } };

interface Rig {
    readonly world: EngineWorld;
    readonly port: DaemonApiPort;
    readonly asked: (HeldRun | 'default')[];
    readonly lines: string[];
}

async function hiddenLane(): Promise<Rig> {
    const world = createEngineWorld({ pacing: { kind: 'smart', quiet: duration(50), maxWait: duration(3_600_000) }, visible: true });
    world.setRead(SPEAKS);
    world.setWriter(WRITES);
    world.setCurator(STORY);
    const real = createEngine(world.plugs);
    real.follow(TAB, followed(LANE, { session: session('s1') }));
    real.turnEnded(TAB, LANE, 'requested');
    await world.settle();
    world.setVisible(false);
    real.turnEnded(TAB, LANE, 'turn-ended');
    await world.settle();
    assert.equal(world.located().length, 1, 'the second run is deferred: the lane is hidden');
    const asked: (HeldRun | 'default')[] = [];
    const engine: Engine = { ...real, curate: (scope, options) => { asked.push(options?.held ?? 'default'); return real.curate(scope, options); } };
    const store = memoryStore();
    store.views.writeTab(viewRecord({ tab: 'w1:t1', column: null, at: Date.now(), lanes: [{ pane: 'w1:p1', agent: 'claude', status: 'idle', title: 'login', cwd: '/repo' }] }));
    const lines: string[] = [];
    const wired = { store, storeHost: 'terminal', router: { current: emptyBoard(), pushTo: (): void => undefined }, engine } as unknown as Wired;
    const daemon = { log: (line: Text): void => { lines.push(line); } } as unknown as DaemonCore;
    const deps: CommandDeps = { wired: () => wired, daemon, bus: { publish: () => undefined } as never, newId: newIdOf, now: () => AT, log: (line) => { lines.push(line); } };
    return { world, port: daemonCommands(deps), asked, lines };
}

const joinTest = 'a joined ask takes the running curation\'s mode: a facts-on-hand ask that meets a force-held-run curation joins it and starts no run of its own';

describe('a hidden lane with a deferred recap run and an expanded view that asks every 5 s', () => {
    test('forcing the held run writes the story at once, after the deferred recap read the new facts', async () => {
        const rig = await hiddenLane();
        const answer = await rig.port.curate(TAB, 'force-held-run');
        assert.deepEqual(answer, { kind: 'ok', value: { tab: TAB, outcome: 'ran' } });
        assert.equal(rig.world.located().length, 2);
        assert.deepEqual(rig.world.changes().map((change) => change.story), ['the work goes on']);
        assert.deepEqual(rig.asked, ['force']);
    });

    test('curating on the facts on hand writes the story and leaves the deferred recap run waiting', async () => {
        const rig = await hiddenLane();
        const answer = await rig.port.curate(TAB, 'facts-on-hand');
        assert.deepEqual(answer, { kind: 'ok', value: { tab: TAB, outcome: 'ran' } });
        assert.equal(rig.world.located().length, 1);
        assert.deepEqual(rig.world.changes().map((change) => change.story), ['the work goes on']);
        assert.deepEqual(rig.asked, ['as-facts']);
    });

    test(`a second ask for the same tab while one curation runs answers joined, says so in the log and starts no second run. ${joinTest}`, async () => {
        const rig = await hiddenLane();
        rig.world.setCurator({ kind: 'block', after: { kind: 'answer', value: { kind: 'curated', text: textOf('{"story":"the work goes on"}') } } });
        const first = rig.port.curate(TAB, 'force-held-run');
        const second = rig.port.curate(TAB, 'force-held-run');
        const third = rig.port.curate(TAB, 'facts-on-hand');
        await rig.world.settle();
        rig.world.release();
        assert.deepEqual(await Promise.all([first, second, third]), [
            { kind: 'ok', value: { tab: TAB, outcome: 'ran' } },
            { kind: 'ok', value: { tab: TAB, outcome: 'joined' } },
            { kind: 'ok', value: { tab: TAB, outcome: 'joined' } },
        ]);
        assert.deepEqual(rig.asked, ['force']);
        assert.equal(rig.lines.filter((line) => line.includes('joined the curation already running')).length, 2);
        assert.deepEqual(rig.world.changes().map((change) => change.story), ['the work goes on']);
    });

    test('the entry for a scope ends with its curation, so the next ask runs again', async () => {
        const rig = await hiddenLane();
        await rig.port.curate(TAB, 'facts-on-hand');
        const again = await rig.port.curate(TAB, 'facts-on-hand');
        assert.equal(again.kind, 'ok');
        assert.deepEqual(rig.asked, ['as-facts', 'as-facts']);
    });
});

describe('with session scopes on, the expanded view asks for the session scope, not the tab', () => {
    test('the command knows a session scope that has a view, curates it and writes its story; an unknown scope is refused and logged', async () => {
        const home = scratchDir('curate-hidden-lane-scopes');
        mkdirSync(join(home, 'config'), { recursive: true });
        const restore = overlay({ HOME: home, HERDR_PLUGIN_CONFIG_DIR: join(home, 'config'), TAB_RECAP_SESSION_SCOPES: 'on' });
        const curators: Curators = { backend: must(parseText('fake/test')), write: (): Promise<Curated> => Promise.resolve({ kind: 'curated', text: textOf('{"story":"the session goes on"}') }) };
        const asked: string[] = [];
        const lines: string[] = [];
        const world = scopeWorld({
            ...scopesOn({ name: 'curate-hidden-lane-scopes' }),
            wire: (plugs) => {
                const curation = curationOf({ store: plugs.store, curator: () => curators, transcripts: plugs.transcripts, clock: plugs.clock, log: (line) => { lines.push(line); } });
                const events = new EventStream({ tokens: { report: (): Promise<{ kind: 'done' }> => Promise.resolve({ kind: 'done' }) }, workspaces: { reportWorkspace: (): Promise<{ kind: 'done' }> => Promise.resolve({ kind: 'done' }), workspaces: (): Promise<{ kind: 'workspaces'; ids: [] }> => Promise.resolve({ kind: 'workspaces', ids: [] }) }, enabled: (): 'present' => 'present', startedAt: instant(1), log: (): void => undefined });
                return wireEngine({ store: plugs.store, backends: { summarizer: () => plugs.writer, enumerator: () => null }, transcripts: plugs.transcripts, clock: plugs.clock, repos: NO_REPOS, curation, events, board: emptyBoard, ledger: (): void => undefined, log: (line) => { plugs.log(line); } });
            },
        });
        try {
            const lane = world.lane(TERMINAL_LANE);
            world.recaps.sync(tabId(TERMINAL_LANE.tab), [lane]);
            world.say(SESSION_X, askOf('story', 2));
            await world.turn(TERMINAL_LANE, [lane]);
            const engine: Engine = { ...world.engine, curate: (scope, options) => { asked.push(String(scope)); return world.engine.curate(scope, options); } };
            const wired = { store: world.store, storeHost: 'terminal', router: { current: emptyBoard(), pushTo: (): void => undefined }, engine } as unknown as Wired;
            const daemon = { log: (line: Text): void => { lines.push(line); } } as unknown as DaemonCore;
            const port = daemonCommands({ wired: () => wired, daemon, bus: { publish: () => undefined } as never, newId: newIdOf, now: () => AT, log: (line) => { lines.push(line); } });
            assert.deepEqual(await port.curate(tabId(SCOPE_X), 'force-held-run'), { kind: 'ok', value: { tab: tabId(SCOPE_X), outcome: 'ran' } });
            assert.deepEqual(asked, [SCOPE_X]);
            const stories = world.store.db.prepare('SELECT story_text FROM task WHERE tab_id = ? AND story_text IS NOT NULL').all(SCOPE_X).map((row) => String(row['story_text']));
            assert.deepEqual(stories, ['the session goes on']);
            const unknownScope = tabId('ss:claude:b2005eba-1111-2222-3333-444455556666');
            assert.deepEqual(await port.curate(unknownScope, 'force-held-run'), { kind: 'refused', reason: 'unknown-tab', detail: null });
            assert.deepEqual(asked, [SCOPE_X]);
            assert.ok(lines.some((line) => line.includes(`curator ${unknownScope}: refused`)));
        } finally {
            world.done();
            restore();
            rmSync(home, { recursive: true, force: true });
        }
    });
});
