import { instant, type Duration, type Instant } from '@stateforge-labs/session-ledger';
import type { ManualClock } from '@stateforge-labs/session-ledger/testkit';
import type { Cancel, Time, Timers } from '#src/ports/timers.ts';

interface Due {
    readonly at: number;
    readonly seq: number;
    readonly period: number | null;
    readonly fire: () => void;
}

const drained = (): Promise<void> => new Promise<void>((resolve) => { setImmediate(resolve); });

export class ManualTime implements Time {
    readonly clock: ManualClock;
    readonly timers: Timers;
    private nowMs: number;
    private serial = 0;
    private readonly queue = new Map<number, Due>();

    constructor(start: Instant = instant(0)) {
        this.nowMs = start;
        this.clock = { now: (): Instant => instant(this.nowMs), set: (ms: number): void => { this.nowMs = ms; } };
        this.timers = {
            after: (wait: Duration, fire: () => void): Cancel => this.schedule(wait, null, fire),
            sleep: (wait: Duration): Promise<void> => new Promise<void>((resolve) => { this.schedule(wait, null, resolve); }),
            every: (period: Duration, fire: () => void): Cancel => this.schedule(period, period, fire),
        };
    }

    pending(): number {
        return this.queue.size;
    }

    async advance(span: Duration): Promise<void> {
        const target = this.nowMs + span;
        await drained();
        for (let next = this.earliest(target); next !== null; next = this.earliest(target)) {
            this.queue.delete(next.seq);
            this.nowMs = next.at;
            if (next.period !== null) {
                this.enqueue(next.seq, next.at + Math.max(1, next.period), next.period, next.fire);
            }
            next.fire();
            await drained();
        }
        this.nowMs = target;
        await drained();
    }

    private schedule(wait: Duration, period: Duration | null, fire: () => void): Cancel {
        this.serial += 1;
        const seq = this.serial;
        this.enqueue(seq, this.nowMs + Math.max(0, wait), period, fire);
        return (): void => { this.queue.delete(seq); };
    }

    private enqueue(seq: number, at: number, period: number | null, fire: () => void): void {
        this.queue.set(seq, { at, seq, period, fire });
    }

    private earliest(limit: number): Due | null {
        let best: Due | null = null;
        for (const due of this.queue.values()) {
            if (due.at <= limit && (best === null || due.at < best.at || (due.at === best.at && due.seq < best.seq))) {
                best = due;
            }
        }
        return best;
    }
}
