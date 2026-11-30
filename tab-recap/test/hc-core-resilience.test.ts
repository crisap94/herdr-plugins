import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duration } from '#src/adapters/herdr-core/sdk-core.ts';
import { HcCoreFleet } from '#src/adapters/herdr-core/fleet.ts';
import { CoreLink } from '#src/adapters/herdr-core/sdk-core.ts';
import { PathHarnessDirectory } from '#src/adapters/harness/on-path.ts';
import { kindOf } from '#test/fakes/agent-kind.ts';
import type { CoreEventsTiming } from '#src/adapters/herdr-core/sdk-core.ts';
import type { CoreLinkTiming } from '#src/adapters/herdr-core/sdk-core.ts';
import type { FleetFrame } from '#src/ports/fleet-source.ts';
import { FakeHcCore, frame, later } from '@stateforge-labs/herdr-sdk/core/test-kit';

const LINK: CoreLinkTiming = { helloTimeout: duration(300), backoffBase: duration(40), backoffCap: duration(160) };
const EVENTS: CoreEventsTiming = { backoffBase: duration(30), backoffCap: duration(120), silence: duration(5000) };
const noSession = (): null => null;
const status = (state: string): Record<string, unknown> => ({ records: {}, reported: true, status: { app: 'claude-code', state } });

async function until(ready: () => boolean, tries = 150): Promise<void> {
    for (let spent = 0; spent < tries && !ready(); spent += 1) {
        await later(20);
    }
    assert.ok(ready(), 'waited for the condition');
}

function framesOf(stream: AsyncIterable<FleetFrame>): FleetFrame[] {
    const seen: FleetFrame[] = [];
    void (async (): Promise<void> => { for await (const next of stream) { seen.push(next); } })();
    return seen;
}

test('a fleet stream stays alive while its core is away and resubscribes when it returns, and ends cleanly once the fleet shuts down', async () => {
    const core = await FakeHcCore.start();
    const fleet = new HcCoreFleet({ harnesses: new PathHarnessDirectory([kindOf('claude')]), sessions: noSession, path: core.path, linkTiming: LINK, eventsTiming: EVENTS });
    const observed = { ended: false };
    try {
        const opened = await fleet.subscribe();
        assert.ok(opened.kind === 'stream');
        void (async (): Promise<void> => {
            for await (const next of opened.stream.frames()) {
                void next;
            }
            observed.ended = true;
        })();
        await until(() => core.subscribed === 1);
        await core.down();
        await later(400);
        assert.equal(observed.ended, false, 'the stream outlives the closed socket');
        await core.up();
        await until(() => core.subscribed === 1);
        assert.equal(observed.ended, false);
        assert.deepEqual(await fleet.shutdown(), { kind: 'done' });
        await until(() => observed.ended);
    } finally {
        await fleet.shutdown();
        await core.stop();
    }
});

test('a core that accepts, says hello and drops every connection is retried slower each time', async () => {
    const core = await FakeHcCore.start();
    const hello = Reflect.get(frame('hello'), 'result');
    core.on('hello', () => { setTimeout(() => { core.dropAll(); }, 5); return hello; });
    const link = new CoreLink({ path: core.path, timing: LINK });
    try {
        await link.open();
        await later(700);
        assert.ok(core.connections >= 3, `${core.connections} connections`);
        assert.ok(core.connections <= 8, `${core.connections} connections in 700 ms`);
    } finally {
        await link.close();
        await core.stop();
    }
});

test('a second subscribe leaves the first stream running; each stream seeds silently and closing one keeps the other', async () => {
    const core = await FakeHcCore.start();
    const fleet = new HcCoreFleet({ harnesses: new PathHarnessDirectory([kindOf('claude')]), sessions: noSession, path: core.path, linkTiming: LINK, eventsTiming: EVENTS });
    try {
        const first = await fleet.subscribe();
        assert.ok(first.kind === 'stream');
        const firstFrames = framesOf(first.stream.frames());
        await until(() => core.subscribed === 1);
        const second = await fleet.subscribe();
        assert.ok(second.kind === 'stream');
        const secondFrames = framesOf(second.stream.frames());
        await until(() => core.subscribed === 2);
        await later(100);
        assert.equal(firstFrames.length, 0);
        assert.equal(secondFrames.length, 0);
        core.event('status', 't1', status('idle'));
        await until(() => firstFrames.length === 1 && secondFrames.length === 1);
        assert.deepEqual(firstFrames, secondFrames);
        first.stream.close();
        await until(() => core.subscribed === 1);
        core.event('status', 't2', status('working'));
        await until(() => secondFrames.length === 2);
        assert.equal(firstFrames.length, 1);
        assert.deepEqual(await fleet.shutdown(), { kind: 'done' });
        await until(() => core.open === 0);
    } finally {
        await fleet.shutdown();
        await core.stop();
    }
});
