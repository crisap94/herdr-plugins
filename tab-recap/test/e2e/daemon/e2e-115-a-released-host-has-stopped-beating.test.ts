import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { FakeHcCore } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { must, parseDirectory } from '@stateforge-labs/session-ledger';
import { openStoreAt, type Store } from '#src/adapters/db/database.ts';
import { SystemClock } from '#src/adapters/os/system-clock.ts';
import { stageHosts, type Hosts } from '#src/daemon/hosts.ts';
import type { HostRouter } from '#src/daemon/host-router.ts';
import { Informer, type InformerHooks } from '#src/recap/application/informer.ts';
import type { FsPath } from '#src/recap/domain/fs-path.ts';
import { DEFAULT_POLICY } from '#src/recap/domain/policy.ts';
import { SYSTEM_CLOCK } from '#src/ports/timers.ts';
import { scratchDir } from '#test/db/support.ts';
import { paneId } from '#test/support/ids.ts';

const DESK = 'tb00000000000000000000000000000115';
const DESK_PANE = 't21';
const WITHIN = 20_000;
const HELD_MS = 300;

const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

async function until(ready: () => boolean, what: string): Promise<void> {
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

interface Gate {
    held: boolean;
    waiting: number;
    open: () => void;
}

describe('a desktop host stopped while it carries out a board change', () => {
    const saved = new Map<string, string | undefined>();
    const beats: number[] = [];
    const gate: Gate = { held: false, waiting: 0, open: () => undefined };
    let core: FakeHcCore;
    let store: Store;
    let hosts: Hosts;
    let router: HostRouter;
    let root: string;

    const hooks: InformerHooks = {
        onIntents: async () => {
            if (!gate.held) {
                return;
            }
            gate.waiting += 1;
            await new Promise<void>((resolve) => { gate.open = resolve; });
        },
        onBlind: () => undefined,
        onUnknownKind: () => undefined,
        onBeat: () => { beats.push(Date.now()); },
        sessionIdentity: () => null,
    };

    before(async () => {
        root = scratchDir('e2e-115');
        for (const directory of ['run', 'home', 'state', 'g']) {
            mkdirSync(join(root, directory), { recursive: true });
        }
        const pinned = { HC_SOCKET: join(root, 'hc-absent.sock'), XDG_RUNTIME_DIR: join(root, 'run'), HOME: join(root, 'home'), TAB_RECAP_STATE: join(root, 'state'), TAB_RECAP_GUI_DIR: join(root, 'g') };
        for (const [key, value] of Object.entries(pinned)) {
            saved.set(key, process.env[key]);
            process.env[key] = value;
        }
        core = await FakeHcCore.start();
        core.terminals = [deskAgent('idle')];
        const opened = openStoreAt(join(root, 'state', 'tab-recap.db') as FsPath);
        assert.equal(opened.kind, 'ready');
        store = opened;
        const staged = stageHosts(store, { names: ['desktop'], storeHost: 'desktop' });
        router = staged.router;
        hosts = staged.hosts({
            root: must(parseDirectory(root)),
            time: { clock: SYSTEM_CLOCK },
            informerFor: (fleet) => new Informer(fleet, new SystemClock(), DEFAULT_POLICY, hooks),
            log: () => undefined,
            flush: () => Promise.resolve(),
            desktop: { path: core.path, claudeHome: must(parseDirectory(join(root, 'home', '.claude'))) },
        });
        await hosts.start();
        await until(() => router.hostOfPane(paneId(DESK_PANE)) !== null, 'the desktop board holds its pane');
    });

    after(async () => {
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
    });

    test('release returns only after the board change in hand has ended, so no beat follows it', { timeout: 30_000 }, async () => {
        await until(() => router.informerOf('desktop')?.current.lanes.get(paneId(DESK_PANE))?.status === 'idle', 'the lane is idle');
        gate.held = true;
        core.event('status', DESK_PANE, { records: {}, reported: true, status: { app: 'claude-code', state: 'working' } });
        core.event('status', DESK_PANE, { records: {}, reported: true, status: { app: 'claude-code', state: 'idle' } });
        await until(() => gate.waiting > 0, 'the host carries out a board change');
        await hosts.halt();
        setTimeout(() => { gate.held = false; gate.open(); }, HELD_MS);
        await hosts.release();
        const released = Date.now();
        await nap(HELD_MS * 2);
        assert.deepEqual(beats.filter((at) => at > released), [], 'no beat after release returned');
        assert.equal(router.current.lanes.size, 0);
    });
});
