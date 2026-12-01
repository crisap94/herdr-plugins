import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionShare } from '#src/ports/session-history.ts';
import { DESKTOP_LANE, TERMINAL_LANE, floorWorld, turnsOf, type Span } from './floor-world.ts';

const TURNS = 400;
const BATCH = 10;
const TERMINAL_FROM = 200;

interface Replay {
    readonly calls: number;
    readonly spans: readonly Span[];
    readonly size: number;
}

const total = (spans: readonly Span[]): number => spans.reduce((sum, span) => sum + (span.to - span.from), 0);

function unionOf(spans: readonly Span[]): number {
    const sorted = spans.toSorted((a, b) => a.from - b.from);
    let covered = 0;
    let reach = -1;
    for (const span of sorted) {
        const from = Math.max(span.from, reach);
        if (span.to > from) covered += span.to - from;
        reach = Math.max(reach, span.to);
    }
    return covered;
}

async function replay(share: SessionShare): Promise<Replay> {
    const world = floorWorld({ name: `floor-replay-${share}`, share });
    try {
        for (let at = 0; at < TURNS; at += BATCH) {
            world.append(turnsOf(`t${String(at)}`, BATCH));
            world.clock.at += 60_000;
            const live = at >= TERMINAL_FROM ? [DESKTOP_LANE, TERMINAL_LANE] : [DESKTOP_LANE];
            const order = (at / BATCH) % 2 === 0 ? live : live.toReversed();
            for (const lane of order) await world.turn(lane);
        }
        return { calls: world.calls.length, spans: [...world.spans], size: world.size() };
    } finally {
        world.done();
    }
}

test('the measured 9b35eba4 overlap is read once', async () => {
    const on = await replay('on');
    const off = await replay('off');
    assert.equal(total(on.spans), unionOf(on.spans), 'on: no byte is read twice');
    assert.equal(unionOf(on.spans), on.size, 'on: every byte is read once');
    assert.ok(on.calls <= off.calls, `on: ${String(on.calls)} calls, at most the off run's ${String(off.calls)}`);
    assert.ok(total(off.spans) > unionOf(off.spans), 'off: the overlap is read twice, as measured');
    assert.ok(off.calls > on.calls, 'off: the second tab makes its own calls for the overlap');
});
