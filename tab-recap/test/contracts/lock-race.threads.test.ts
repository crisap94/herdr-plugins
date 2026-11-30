import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { must } from '@stateforge-labs/session-ledger';
import { DaemonLock } from '#src/adapters/os/daemon-lock.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parsePid } from '#src/recap/domain/pid.ts';
import { onMainThread, startThread, threadData } from '#test/support/threads.ts';

const STARTERS = 8;
const FIRST_PID = 7_000;
const DEAD_PID = 6_999;
const BOOT = 'race-boot';
const SLOT = 2;
const HEADER = 2;
const ACQUIRED = 1;
const HELD = 2;

interface Race {
    readonly root: string;
    readonly pid: number;
    readonly gate: SharedArrayBuffer;
    readonly slot: number;
}

interface Said {
    readonly pid: number;
    readonly kind: 'acquired' | 'held';
    readonly holder: number | null;
}

function startRacing(): void {
    const race = threadData() as Race;
    const gate = new Int32Array(race.gate);
    Atomics.add(gate, 1, 1);
    Atomics.wait(gate, 0, 0);
    const pid = must(parsePid(race.pid));
    const lock = new DaemonLock(fsPathOf(race.root), { alive: (other): 'dead' | 'live' => (other === DEAD_PID ? 'dead' : 'live'), bootId: (): null => null });
    const answer = lock.acquire(pid, null);
    Atomics.store(gate, HEADER + race.slot * SLOT, answer.kind === 'acquired' ? ACQUIRED : HELD);
    Atomics.store(gate, HEADER + race.slot * SLOT + 1, answer.kind === 'held' ? answer.holder?.pid ?? 0 : 0);
}

async function raced(root: string): Promise<readonly Said[]> {
    const gate = new SharedArrayBuffer((HEADER + STARTERS * SLOT) * Int32Array.BYTES_PER_ELEMENT);
    const flags = new Int32Array(gate);
    const finished = Array.from({ length: STARTERS }, (_, slot) => startThread(new URL(import.meta.url), { root, pid: FIRST_PID + slot, gate, slot } satisfies Race));
    while (Atomics.load(flags, 1) < STARTERS) {
        await new Promise<void>((resolve) => { setTimeout(resolve, 1); });
    }
    Atomics.store(flags, 0, 1);
    Atomics.notify(flags, 0);
    await Promise.all(finished);
    return Array.from({ length: STARTERS }, (_, slot): Said => {
        const holder = Atomics.load(flags, HEADER + slot * SLOT + 1);
        return { pid: FIRST_PID + slot, kind: Atomics.load(flags, HEADER + slot * SLOT) === ACQUIRED ? 'acquired' : 'held', holder: holder === 0 ? null : holder };
    });
}

const staleNames = (root: string): string[] => readdirSync(root).filter((name) => name.startsWith('daemon.lock.stale.'));

const sandbox = (): string => mkdtempSync(join(tmpdir(), 'lock-race-'));

function checkOneWinner(root: string, said: readonly Said[]): void {
    const winners = said.filter((entry) => entry.kind === 'acquired');
    assert.equal(winners.length, 1, JSON.stringify(said));
    assert.equal(said.filter((entry) => entry.kind === 'held').length, STARTERS - 1);
    assert.equal(new DaemonLock(fsPathOf(root), { bootId: (): null => null }).holder()?.pid, winners[0]?.pid);
    assert.deepEqual(staleNames(root), []);
}

if (onMainThread()) {
    test('eight starters on a stale lock racing as threads: exactly one takes it over', { timeout: 30_000 }, async () => {
        const root = sandbox();
        try {
            writeFileSync(join(root, 'daemon.lock'), `${DEAD_PID}\n\n1000\n${BOOT}\n`);
            checkOneWinner(root, await raced(root));
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });

    test('eight starters on an empty root racing as threads for one lock: exactly one creates it', { timeout: 30_000 }, async () => {
        const root = sandbox();
        try {
            checkOneWinner(root, await raced(root));
        } finally {
            rmSync(root, { recursive: true, force: true });
        }
    });
} else {
    startRacing();
}
