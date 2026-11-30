import type { Duration } from '@stateforge-labs/session-ledger';
import { SYSTEM_TIMERS, type Cancel, type Timers } from '#src/ports/timers.ts';

export type Bounded = 'done' | 'timeout';

export async function boundedBy(task: Promise<void>, limit: Duration, timers: Timers = SYSTEM_TIMERS): Promise<Bounded> {
    const waiting: { cancel?: Cancel } = {};
    const late = new Promise<'timeout'>((resolve) => { waiting.cancel = timers.after(limit, () => { resolve('timeout'); }); });
    try {
        return await Promise.race([task.then((): 'done' => 'done'), late]);
    } finally {
        waiting.cancel?.();
    }
}

export async function withinBy<T>(task: Promise<T>, limit: Duration, fallback: T, timers: Timers = SYSTEM_TIMERS): Promise<T> {
    const waiting: { cancel?: Cancel } = {};
    const late = new Promise<T>((resolve) => { waiting.cancel = timers.after(limit, () => { resolve(fallback); }); });
    try {
        return await Promise.race([task, late]);
    } finally {
        waiting.cancel?.();
    }
}
