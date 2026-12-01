import type { Cancel, Timers } from '#src/ports/timers.ts';
import type { ExitCode } from '#src/daemon/run-daemon.ts';

export interface OwnTimers { readonly timers: Timers; halt(): void }

const never = (): Promise<void> => new Promise<void>(() => undefined);

export function ownTimers(base: Timers): OwnTimers {
    const live = new Set<Cancel>();
    let halted = false;
    const track = (start: (fire: () => void) => Cancel, fire: () => void, once: boolean): Cancel => {
        const holder: { cancel: Cancel } = { cancel: (): void => undefined };
        const forget = (): void => { live.delete(holder.cancel); };
        holder.cancel = start(() => { if (once) { forget(); } if (!halted) { fire(); } });
        live.add(holder.cancel);
        return (): void => { forget(); holder.cancel(); };
    };
    return {
        timers: {
            after: (wait, fire) => track((run) => base.after(wait, run), fire, true),
            every: (period, fire) => track((run) => base.every(period, run), fire, false),
            sleep: (wait) => (halted ? never() : base.sleep(wait).then(() => (halted ? never() : undefined))),
        },
        halt: (): void => { halted = true; [...live].forEach((cancel) => { cancel(); }); live.clear(); },
    };
}

export interface Held {
    readonly stop: Set<() => void>;
    readonly stopped: Promise<ExitCode>;
    readonly cancel: () => void;
    readonly freeze: () => void;
    readonly frozen: () => boolean;
}

export function signalled(running: Held, sent: NodeJS.Signals): () => void {
    if (sent === 'SIGKILL' || running.stop.size === 0) {
        return running.cancel;
    }
    if (sent === 'SIGSTOP') {
        return running.freeze;
    }
    return running.frozen() ? (): void => undefined : (): void => { [...running.stop].forEach((stop) => { stop(); }); };
}

