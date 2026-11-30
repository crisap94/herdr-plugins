import { instant, type Clock, type Duration, type Instant } from '@stateforge-labs/session-ledger';

export type Cancel = () => void;

export type TimerHold = 'keep-alive' | 'detached';

export interface Timers {
    after(wait: Duration, fire: () => void): Cancel;
    sleep(wait: Duration): Promise<void>;
    every(period: Duration, fire: () => void): Cancel;
}

export class SystemTimers implements Timers {
    private readonly hold: TimerHold;

    constructor(hold: TimerHold = 'keep-alive') {
        this.hold = hold;
    }

    after(wait: Duration, fire: () => void): Cancel {
        const handle = setTimeout(fire, wait);
        if (this.hold === 'detached') {
            handle.unref();
        }
        return (): void => { clearTimeout(handle); };
    }

    sleep(wait: Duration): Promise<void> {
        return new Promise<void>((resolve) => { this.after(wait, resolve); });
    }

    every(period: Duration, fire: () => void): Cancel {
        const handle = setInterval(fire, period);
        if (this.hold === 'detached') {
            handle.unref();
        }
        return (): void => { clearInterval(handle); };
    }
}

export const SYSTEM_TIMERS: Timers = new SystemTimers();
export const DETACHED_TIMERS: Timers = new SystemTimers('detached');
export const SYSTEM_CLOCK: Clock = { now: (): Instant => instant(Date.now()) };

export interface Time {
    readonly clock: Clock;
    readonly timers: Timers;
}

export const SYSTEM_TIME: Time = { clock: SYSTEM_CLOCK, timers: SYSTEM_TIMERS };
