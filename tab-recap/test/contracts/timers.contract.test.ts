import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duration, type Duration } from '@stateforge-labs/session-ledger';
import { DETACHED_TIMERS, SYSTEM_CLOCK, SYSTEM_TIMERS, type Time } from '#src/ports/timers.ts';
import { ManualTime } from '../support/manual-time.ts';

const WAIT = duration(40);
const EARLY = duration(5);
const LATE = duration(120);

interface Subject {
    readonly name: string;
    readonly make: () => { readonly time: Time; readonly pass: (span: Duration) => Promise<void> };
}

const realPass = (span: Duration): Promise<void> => new Promise<void>((resolve) => { setTimeout(resolve, span); });

const subjects: readonly Subject[] = [
    { name: 'system', make: () => ({ time: { clock: SYSTEM_CLOCK, timers: SYSTEM_TIMERS }, pass: realPass }) },
    { name: 'detached system', make: () => ({ time: { clock: SYSTEM_CLOCK, timers: DETACHED_TIMERS }, pass: realPass }) },
    { name: 'manual', make: () => { const manual = new ManualTime(); return { time: manual, pass: (span: Duration): Promise<void> => manual.advance(span) }; } },
];

for (const { name, make } of subjects) {
    test(`${name}: after fires once, only when its wait has passed`, async () => {
        const { time, pass } = make();
        let fired = 0;
        time.timers.after(WAIT, () => { fired += 1; });
        await pass(EARLY);
        assert.equal(fired, 0);
        await pass(LATE);
        assert.equal(fired, 1);
        await pass(LATE);
        assert.equal(fired, 1);
    });

    test(`${name}: a cancelled after never fires`, async () => {
        const { time, pass } = make();
        let fired = 0;
        const cancel = time.timers.after(WAIT, () => { fired += 1; });
        cancel();
        await pass(LATE);
        assert.equal(fired, 0);
    });

    test(`${name}: sleep resolves after its wait`, async () => {
        const { time, pass } = make();
        let woke = false;
        void time.timers.sleep(WAIT).then((): boolean => { woke = true; return woke; });
        await pass(EARLY);
        assert.equal(woke, false);
        await pass(LATE);
        assert.equal(woke, true);
    });

    test(`${name}: every repeats until cancelled`, async () => {
        const { time, pass } = make();
        let fired = 0;
        const cancel = time.timers.every(duration(20), () => { fired += 1; });
        await pass(LATE);
        cancel();
        const seen = fired;
        assert.ok(seen >= 2, `fired ${String(seen)} times`);
        await pass(LATE);
        assert.equal(fired, seen);
    });

    test(`${name}: callbacks fire in due order`, async () => {
        const { time, pass } = make();
        const order: string[] = [];
        time.timers.after(duration(60), () => { order.push('late'); });
        time.timers.after(duration(10), () => { order.push('early'); });
        await pass(LATE);
        assert.deepEqual(order, ['early', 'late']);
    });

    test(`${name}: the clock moves forward by the time passed`, async () => {
        const { time, pass } = make();
        const before = time.clock.now();
        await pass(WAIT);
        assert.ok(time.clock.now() - before >= WAIT - 2);
    });
}

test('manual: a timer set inside a callback fires within the same advance when due', async () => {
    const manual = new ManualTime();
    const order: string[] = [];
    manual.timers.after(duration(10), () => { order.push('first'); manual.timers.after(duration(10), () => { order.push('second'); }); });
    await manual.advance(duration(25));
    assert.deepEqual(order, ['first', 'second']);
    assert.equal(manual.pending(), 0);
});

test('manual: an awaited sleep chain resumes at each step', async () => {
    const manual = new ManualTime();
    const marks: number[] = [];
    const run = (async (): Promise<void> => {
        await manual.timers.sleep(duration(10));
        marks.push(manual.clock.now());
        await manual.timers.sleep(duration(10));
        marks.push(manual.clock.now());
    })();
    await manual.advance(duration(30));
    await run;
    assert.deepEqual(marks, [10, 20]);
});
