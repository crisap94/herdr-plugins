import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { FakeHcCore } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { duration, must, parseDirectory } from '@stateforge-labs/session-ledger';
import { openStoreAt, type Store } from '#src/adapters/db/database.ts';
import { SystemClock } from '#src/adapters/os/system-clock.ts';
import type { StopLimits, StopParts } from '#src/daemon/daemon-stop.ts';
import { stageHosts, type Hosts } from '#src/daemon/hosts.ts';
import type { HostRouter } from '#src/daemon/host-router.ts';
import type { SocketPath } from '#src/adapters/herdr-core/sdk-core.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import { Informer, type InformerHooks } from '#src/recap/application/informer.ts';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import { DEFAULT_POLICY } from '#src/recap/domain/policy.ts';
import { SYSTEM_CLOCK } from '#src/ports/timers.ts';
import { scratchDir } from '#test/db/support.ts';
import { paneId } from '#test/support/ids.ts';

export const DESK = 'tb00000000000000000000000000000115';
export const DESK_PANE = 't21';
export const HELD_MS = 300;
const WITHIN = 20_000;

export const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function until(ready: () => boolean, what: string): Promise<void> {
    const deadline = Date.now() + WITHIN;
    while (!ready() && Date.now() < deadline) {
        await nap(10);
    }
    assert.ok(ready(), what);
}

const deskAgent = (state: string): Record<string, unknown> => ({
    address: DESK_PANE, state: 'live', cwd: '/work', title: 'desk agent', labels: { 'herdr.tab': DESK, 'herdr.space': 'sp1', where: 'S / 1' },
    foreground: { pid: 4343, cwd: '/work', name: 'claude' }, status: { app: 'claude-code', state },
});

export const statusOf = (state: string): Record<string, unknown> => ({ records: {}, reported: true, status: { app: 'claude-code', state } });

export interface Seen {
    readonly kind: string;
    readonly open: boolean;
}

export interface Gate {
    held: boolean;
    waiting: number;
    calls: number;
    open: () => void;
}

export interface HostStopWorld {
    readonly core: FakeHcCore;
    readonly store: Store;
    readonly hosts: Hosts;
    readonly router: HostRouter;
    readonly informers: readonly Informer[];
    readonly gate: Gate;
    readonly seen: readonly Seen[];
    readonly beats: readonly number[];
    closed(): boolean;
    holdTurn(): Promise<number>;
    queueClosure(): void;
    parts(limits: StopLimits, slots?: () => Promise<void>): StopParts;
    close(): Promise<void>;
}

export const SHORT: StopLimits = { event: duration(400), shutdown: duration(600), flush: duration(400) };

export async function hostStopWorld(names: readonly RecapHostName[] = ['desktop']): Promise<HostStopWorld> {
    const saved = new Map<string, string | undefined>();
    const root = scratchDir('e2e-115');
    for (const directory of ['run', 'home', 'state', 'g']) {
        mkdirSync(join(root, directory), { recursive: true });
    }
    const pinned = { HC_SOCKET: join(root, 'hc-absent.sock'), XDG_RUNTIME_DIR: join(root, 'run'), HOME: join(root, 'home'), TAB_RECAP_STATE: join(root, 'state'), TAB_RECAP_GUI_DIR: join(root, 'g') };
    for (const [key, value] of Object.entries(pinned)) {
        saved.set(key, process.env[key]);
        process.env[key] = value;
    }
    const gate: Gate = { held: false, waiting: 0, calls: 0, open: () => undefined };
    const seen: Seen[] = [];
    const beats: number[] = [];
    const informers: Informer[] = [];
    const shut = { value: false };
    const core = await FakeHcCore.start();
    core.terminals = [deskAgent('idle')];
    const opened = openStoreAt(join(root, 'state', 'tab-recap.db') as FsPath);
    assert.equal(opened.kind, 'ready');
    const store = opened;
    const hooks: InformerHooks = {
        onIntents: async (intents) => {
            gate.calls += 1;
            seen.push(...intents.map((intent) => ({ kind: intent.kind, open: !shut.value })));
            if (!gate.held) {
                return;
            }
            gate.waiting += 1;
            await new Promise<void>((resolve) => { gate.open = resolve; });
            seen.push({ kind: 'done', open: !shut.value });
        },
        onBlind: () => undefined,
        onUnknownKind: () => undefined,
        onBeat: () => { beats.push(Date.now()); },
        sessionIdentity: () => null,
    };
    const staged = stageHosts(store, { names, storeHost: 'desktop' });
    const router = staged.router;
    const hosts = staged.hosts({
        root: must(parseDirectory(root)),
        time: { clock: SYSTEM_CLOCK },
        informerFor: (fleet) => { const made = new Informer(fleet, new SystemClock(), DEFAULT_POLICY, hooks); informers.push(made); return made; },
        log: () => undefined,
        flush: () => Promise.resolve(),
        desktop: { path: core.path, claudeHome: must(parseDirectory(join(root, 'home', '.claude'))) },
        terminal: join(root, 'herdr-absent.sock') as SocketPath,
    });
    await hosts.start();
    await until(() => router.hostOfPane(paneId(DESK_PANE)) !== null, 'the desktop board holds its pane');
    await until(() => router.informerOf('desktop')?.current.lanes.get(paneId(DESK_PANE))?.status === 'idle', 'the lane is idle');

    const holdTurn = async (): Promise<number> => {
        gate.held = true;
        core.event('status', DESK_PANE, statusOf('working'));
        core.event('status', DESK_PANE, statusOf('idle'));
        await until(() => gate.waiting > 0, 'the host carries out a board change');
        return gate.calls;
    };

    return {
        core, store, hosts, router, informers, gate, seen, beats, holdTurn,
        closed: () => shut.value,
        queueClosure: () => { router.informerOf('desktop')?.push({ kind: 'closed', pane: paneId(DESK_PANE) }); },
        parts: (limits, slots = () => Promise.resolve()) => ({
            announce: () => Promise.resolve(), hosts, slots, flush: () => Promise.resolve(), registry: { stop: () => undefined },
            store: { close: () => { shut.value = true; } }, cancels: [], log: () => undefined, limits,
        }),
        close: async () => {
            gate.held = false;
            gate.open();
            await hosts.stop();
            store.close();
            await core.stop();
            for (const [key, value] of saved) {
                if (value === undefined) {
                    delete process.env[key];
                } else {
                    process.env[key] = value;
                }
            }
            rmSync(root, { recursive: true, force: true });
        },
    };
}
