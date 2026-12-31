import { must } from '@stateforge-labs/session-ledger';
import { parseCount, type Count } from '@stateforge-labs/session-ledger';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import type { Duration, Instant, NonEmptyText } from '@stateforge-labs/session-ledger';
import { DETACHED_TIMERS, type Timers } from '#src/ports/timers.ts';
import type { DaemonEvent, DaemonEvents, EventRead, EventTopic, WakeKind } from '#src/ports/daemon-events.ts';
import { BUS_RING } from './constants.ts';

interface Waiter {
    readonly since: Count;
    readonly release: (read: EventRead) => void;
}

interface Wake {
    readonly heard: () => void;
    readonly leave: () => void;
}

export class DaemonBus implements DaemonEvents {
    private readonly now: () => Instant;
    private readonly size: Count;
    private readonly timers: Timers;
    private readonly ring: DaemonEvent[] = [];
    private readonly waiters = new Set<Waiter>();
    private last: Count = must(parseCount(0));
    private shut: Flag = NO;
    private readonly wakes: Record<WakeKind, Map<NonEmptyText, Set<Wake>>> = { handoff: new Map(), compaction: new Map() };

    constructor(now: () => Instant, size: Count = BUS_RING, timers: Timers = DETACHED_TIMERS) {
        this.now = now;
        this.size = size;
        this.timers = timers;
    }

    current(): Count {
        return this.last;
    }

    waiting(): Count {
        return must(parseCount(this.waiters.size));
    }

    publish(topic: EventTopic, tab: ScopeId | null): void {
        this.last = must(parseCount(this.last + 1));
        this.ring.push({ seq: this.current(), topic, tab, at: this.now() });
        while (this.ring.length > this.size) { this.ring.shift(); }
        this.wake();
    }

    since(seen: Count): EventRead {
        const first = this.ring[0];
        const lost = seen > this.last || (first !== undefined && seen < first.seq - 1);
        if (lost) { return { seq: this.current(), reset: YES, events: [] }; }
        return { seq: this.current(), reset: NO, events: this.ring.filter((event) => event.seq > seen) };
    }

    wait(seen: Count, hold: Duration, gone: AbortSignal): Promise<EventRead> {
        const now = this.since(seen);
        if (this.shut === YES || gone.aborted || now.reset === YES || now.events.length > 0) { return Promise.resolve(now); }
        return new Promise((resolve) => {
            const leave = (): void => { waiter.release(this.since(seen)); };
            const cancel = this.timers.after(hold, leave);
            const waiter: Waiter = {
                since: seen,
                release: (read): void => {
                    cancel();
                    gone.removeEventListener('abort', leave);
                    this.waiters.delete(waiter);
                    resolve(read);
                },
            };
            gone.addEventListener('abort', leave, { once: true });
            this.waiters.add(waiter);
        });
    }

    changed(kind: WakeKind, id: NonEmptyText): void {
        const listeners = this.wakes[kind].get(id);
        if (listeners === undefined) { return; }
        for (const listener of listeners) { listener.heard(); }
    }

    waitFor(kind: WakeKind, id: NonEmptyText, hold: Duration, gone: AbortSignal): Promise<Flag> {
        if (this.shut === YES || gone.aborted) { return Promise.resolve(NO); }
        const table = this.wakes[kind];
        return new Promise((resolve) => {
            const listeners = table.get(id) ?? new Set<Wake>();
            const finish = (answer: Flag): void => {
                cancel();
                gone.removeEventListener('abort', leave);
                listeners.delete(wake);
                if (listeners.size === 0) { table.delete(id); }
                resolve(answer);
            };
            const heard = (): void => { finish(YES); };
            const leave = (): void => { finish(NO); };
            const wake: Wake = { heard, leave };
            const cancel = this.timers.after(hold, leave);
            gone.addEventListener('abort', leave, { once: true });
            listeners.add(wake);
            table.set(id, listeners);
        });
    }

    close(): void {
        this.shut = YES;
        this.wake();
        for (const table of Object.values(this.wakes)) { for (const listeners of table.values()) { for (const listener of listeners) { listener.leave(); } } }
    }

    private wake(): void {
        for (const waiter of this.waiters) { waiter.release(this.since(waiter.since)); }
    }
}
