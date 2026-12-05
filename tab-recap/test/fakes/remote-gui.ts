import { causeOf, must, parseText, textOf, unknown, type NonEmptyText } from '@stateforge-labs/session-ledger';
import type { RemoteFile, RemoteGui } from '#src/ports/remote-gui.ts';

export interface RemoteCall {
    readonly machine: string;
    readonly path: string;
}

export class FakeRemoteGui implements RemoteGui {
    readonly files = new Map<string, string>();
    readonly calls: RemoteCall[] = [];
    readonly down = new Set<string>();
    private readonly flying = new Map<string, number>();
    private peak = 0;
    private gate: Promise<void> | null = null;
    private hung = false;

    put(machine: string, path: string, text: string): void {
        this.files.set(`${machine}|${path}`, text);
    }

    hold(): () => void {
        const opening: { open: () => void } = { open: (): void => undefined };
        this.gate = new Promise<void>((resolve) => { opening.open = resolve; });
        return (): void => { this.gate = null; opening.open(); };
    }

    hang(): void {
        this.hung = true;
    }

    mostAtOnce(): number {
        return this.peak;
    }

    async read(machine: NonEmptyText, path: NonEmptyText): Promise<RemoteFile> {
        this.calls.push({ machine, path });
        const now = (this.flying.get(machine) ?? 0) + 1;
        this.flying.set(machine, now);
        this.peak = Math.max(this.peak, now);
        try {
            if (this.hung) { await new Promise<void>(() => undefined); }
            await this.gate;
            const text = this.files.get(`${machine}|${path}`);
            if (this.down.has(machine) || text === undefined) {
                return unknown({ why: 'unreachable', detail: causeOf(must(parseText('the machine does not answer'))) });
            }
            return { kind: 'file', text: textOf(text) };
        } finally {
            this.flying.set(machine, (this.flying.get(machine) ?? 1) - 1);
        }
    }
}
