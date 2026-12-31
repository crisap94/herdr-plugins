import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEngine, type Pacing } from '@stateforge-labs/session-ledger';
import { createEngineWorld, duration, followed, key, scope, session, type Behaviour, type EngineWorld, type WrittenAnswer } from '@stateforge-labs/session-ledger/testkit';

const TAB = scope('tab-1');

const NO_OPS: Behaviour<WrittenAnswer> = { kind: 'answer', value: { kind: 'written', text: JSON.stringify({ ops: [] }), costUsd: 0 } };

const HIDDEN_WAIT: Pacing = { kind: 'smart', quiet: duration(50), maxWait: duration(60_000) };

const deferred = async (): Promise<{ readonly world: EngineWorld; readonly engine: ReturnType<typeof createEngine> }> => {
    const world = createEngineWorld({ pacing: HIDDEN_WAIT, visible: false });
    world.setWriter(NO_OPS);
    const engine = createEngine(world.plugs);
    engine.follow(TAB, followed(key('a'), { session: session('s1') }));
    engine.turnEnded(TAB, key('a'), 'turn-ended');
    await world.settle();
    assert.equal(world.located().length, 0);
    return { world, engine };
};

test('curate with no option runs the held recap first, as it always did', async () => {
    const { world, engine } = await deferred();
    await engine.curate(TAB);
    assert.equal(world.located().length, 1);
});

test('curate that forces the held run runs it before the curator', async () => {
    const { world, engine } = await deferred();
    await engine.curate(TAB, { held: 'force' });
    assert.equal(world.located().length, 1);
});

test('curate on the facts it has leaves the held recap run waiting', async () => {
    const { world, engine } = await deferred();
    await engine.curate(TAB, { held: 'as-facts' });
    assert.equal(world.located().length, 0);
    assert.ok(world.lines().some((line) => line.endsWith('deferred (not visible)')));
    await engine.flush(TAB);
    assert.equal(world.located().length, 1);
});
