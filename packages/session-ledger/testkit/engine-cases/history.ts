import assert from 'node:assert/strict';
import type { Engine, HistoryFact } from '@stateforge-labs/session-ledger';
import type { Case } from '../run.ts';
import { factOf } from '../facts.ts';
import { followed, key, scope, session } from '../ids.ts';
import type { EngineWorld } from '../world.ts';
import { addOf, countOf, NO_OPS, spoken, writtenOps } from './support.ts';
import { instant } from '../../src/recap/domain/time.ts';
import { textOf } from '../../src/recap/domain/text.ts';
import { scopeIdOf } from '../../src/recap/domain/followed-session-shape.ts';

const SCOPE = scope('one');
const OTHER = scope('two');
const WRITES: readonly string[] = ['beginRun', 'recordRun', 'failRun', 'advance', 'apply'];

const writesOf = (world: EngineWorld): number => WRITES.reduce((sum, name) => sum + countOf(world, name), 0);

const runWritten = async (world: EngineWorld, engine: Engine, text: string): Promise<void> => {
    engine.follow(SCOPE, followed(key('a'), { session: session('s1') }));
    world.setRead(spoken('hello'));
    world.setWriter(writtenOps([addOf('now', text)]));
    engine.turnEnded(SCOPE, key('a'), 'requested');
    await world.settle();
};

const seedHistory = (world: EngineWorld): void => {
    world.store.seed(null, [
        factOf('fct_1', { task: { scope: scopeIdOf(SCOPE), key: textOf(key('a')) }, text: textOf('stored fact'), firstAt: instant(1), lastAt: instant(1) }),
        factOf('fct_2', { task: { scope: scopeIdOf(SCOPE), key: textOf(key('a')) }, text: textOf('closed fact'), state: 'closed', closedWhy: 'done', closedAt: instant(2), firstAt: instant(1), lastAt: instant(2) }),
    ]);
};

const hasText = (facts: readonly HistoryFact[], text: string): boolean => facts.some((fact) => fact.text === text);

export const HIS_CASES: readonly Case<EngineWorld, Engine>[] = [
    {
        id: 'HIS-1',
        group: 'HIS',
        title: 'history after a written run equals the store history of the key',
        level: 'full',
        async run(world, engine) {
            seedHistory(world);
            await runWritten(world, engine, 'history fact');
            const stored = await world.store.facts.historyOf(SCOPE, key('a'));
            assert.ok(stored.length > 0);
            assert.deepEqual(await engine.history(SCOPE, key('a')), stored);
        },
    },
    {
        id: 'HIS-2',
        group: 'HIS',
        title: 'history for a key that was unfollowed returns the same facts as before',
        level: 'full',
        async run(world, engine) {
            seedHistory(world);
            await runWritten(world, engine, 'history fact');
            const before = await engine.history(SCOPE, key('a'));
            assert.ok(before.length > 0);
            engine.unfollow(SCOPE, key('a'));
            assert.deepEqual(await engine.history(SCOPE, key('a')), before);
        },
    },
    {
        id: 'HIS-3',
        group: 'HIS',
        title: 'history for an unknown scope or key is empty',
        level: 'surface',
        async run(_world, engine) {
            engine.follow(SCOPE, followed(key('a'), { session: session('s1') }));
            assert.deepEqual(await engine.history(SCOPE, key('zz')), []);
            assert.deepEqual(await engine.history(OTHER, key('a')), []);
        },
    },
    {
        id: 'HIS-4',
        group: 'HIS',
        title: 'history alone calls no reader, no writer and no store write',
        level: 'full',
        async run(world, engine) {
            engine.follow(SCOPE, followed(key('a'), { session: session('s1') }));
            await world.settle();
            const located = world.located().length;
            const reads = world.reads().length;
            const requests = world.requests().length;
            const writes = writesOf(world);
            const result = await engine.history(SCOPE, key('a'));
            assert.equal(Array.isArray(result), true);
            assert.equal(world.located().length, located);
            assert.equal(world.reads().length, reads);
            assert.equal(world.requests().length, requests);
            assert.equal(writesOf(world), writes);
        },
    },
    {
        id: 'HIS-5',
        group: 'HIS',
        title: 'after a rebind the facts recorded under the old session id are still returned',
        level: 'full',
        async run(world, engine) {
            seedHistory(world);
            await runWritten(world, engine, 'old session fact');
            assert.ok(hasText(await engine.history(SCOPE, key('a')), 'stored fact'));
            engine.sessionStarted(SCOPE, key('a'), { session: session('s2'), cwd: null });
            world.setWriter(NO_OPS);
            await engine.refresh(SCOPE);
            assert.equal(world.located().at(-1)?.session, session('s2'));
            assert.ok(hasText(await engine.history(SCOPE, key('a')), 'stored fact'));
        },
    },
];
