import { closeSync, linkSync, openSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { instant, type Instant } from '@stateforge-labs/session-ledger';
import { parseText, textOf, type Text } from '@stateforge-labs/session-ledger';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import { daemonLiveness, SYSTEM_PROCESS_TABLE, type Liveness, type ProcessTable } from './process-table.ts';

const LOCK_NAME = 'daemon.lock';
const STALE_PREFIX = 'daemon.lock.stale.';
const LEFTOVER_MS = 10_000;
const BOOT_ID = '/proc/sys/kernel/random/boot_id';

export interface LockHolder {
    readonly pid: Pid;
    readonly version: Text | null;
    readonly startedAt: Instant;
    readonly bootId: Text | null;
}

export type { Liveness } from './process-table.ts';
type Round = 'first' | 'retry';
export type LockField = Text | null;
export type ErrorCode = Text | null;
type Creation = 'created' | 'exists';
type Linking = 'linked' | 'exists' | 'gone';

export interface LockAcquired {
    readonly kind: 'acquired';
}

export interface LockHeld {
    readonly kind: 'held';
    readonly holder: LockHolder | null;
}

export type LockAnswer = LockAcquired | LockHeld;

export interface LockDeps {
    readonly alive: (pid: Pid) => Liveness;
    readonly bootId: () => Text | null;
    readonly now: () => Instant;
    readonly afterStaleRead?: () => void;
    readonly table?: ProcessTable;
}

interface LockRead {
    readonly content: Text;
    readonly holder: LockHolder | null;
    readonly writtenAt: Instant;
}

export function parseLockField(input: unknown): LockField {
    const parsed = parseText(input ?? '');
    return parsed.kind === 'ok' && parsed.value !== '' ? parsed.value : null;
}

export const currentBootId = (): Text | null => {
    try {
        return parseLockField(readFileSync(BOOT_ID, 'utf8').trim());
    } catch {
        return null;
    }
};

const ACQUIRED: LockAcquired = { kind: 'acquired' };
const IN_PROGRESS: LockHeld = { kind: 'held', holder: null };

const tableAlive = (table: ProcessTable): LockDeps['alive'] => (pid) => daemonLiveness(table, pid);

const DEFAULTS: LockDeps = { alive: tableAlive(SYSTEM_PROCESS_TABLE), bootId: currentBootId, now: () => instant(Date.now()) };

const holderOf = (content: Text): LockHolder | null => {
    const [pidLine, versionLine, startedLine, bootLine] = content.split('\n');
    const pid = parsePid(pidLine ?? '');
    const started = Number(startedLine);
    if (pid.kind !== 'ok' || startedLine === undefined || startedLine === '' || !Number.isSafeInteger(started)) {
        return null;
    }
    return { pid: pid.value, version: parseLockField(versionLine), startedAt: instant(started), bootId: parseLockField(bootLine) };
};

export function parseErrorCode(input: unknown): ErrorCode {
    return typeof input === 'object' && input !== null ? parseLockField(Reflect.get(input, 'code')) : null;
}

export class DaemonLock {
    private readonly root: FsPath;
    private readonly deps: LockDeps;

    constructor(root: FsPath, deps: Partial<LockDeps> = {}) {
        this.root = root;
        this.deps = { ...DEFAULTS, alive: tableAlive(deps.table ?? SYSTEM_PROCESS_TABLE), ...deps };
    }

    get path(): FsPath {
        return fsPathOf(join(this.root, LOCK_NAME));
    }

    holder(): LockHolder | null {
        return this.read()?.holder ?? null;
    }

    liveHolder(): LockHolder | null {
        const holder = this.holder();
        return holder !== null && this.isLive(holder) === 'live' ? holder : null;
    }

    acquire(pid: Pid, version: Text | null): LockAnswer {
        return this.attempt(pid, version, 'first');
    }

    release(pid: Pid): void {
        if (this.holder()?.pid === pid) {
            rmSync(this.path, { force: true });
        }
    }

    private isLive(holder: LockHolder): Liveness {
        const boot = this.deps.bootId();
        if (holder.bootId !== null && boot !== null && holder.bootId !== boot) {
            return 'dead';
        }
        return this.deps.alive(holder.pid);
    }

    private attempt(pid: Pid, version: Text | null, round: Round): LockAnswer {
        this.clearLeftovers();
        if (this.create(pid, version) === 'created') {
            return ACQUIRED;
        }
        const read = this.read();
        if (read === null) {
            return this.again(pid, version, round);
        }
        const standing = this.standing(read);
        if (standing !== null) {
            return standing;
        }
        this.deps.afterStaleRead?.();
        return this.takeOver(pid, version, read, round);
    }

    private again(pid: Pid, version: Text | null, round: Round): LockAnswer {
        return round === 'first' ? this.attempt(pid, version, 'retry') : this.held();
    }

    private standing(read: LockRead): LockHeld | null {
        if (read.holder !== null) {
            return this.isLive(read.holder) === 'live' ? { kind: 'held', holder: read.holder } : null;
        }
        return this.deps.now() - read.writtenAt <= LEFTOVER_MS ? IN_PROGRESS : null;
    }

    private takeOver(pid: Pid, version: Text | null, read: LockRead, round: Round): LockAnswer {
        const stale = fsPathOf(join(this.root, `${STALE_PREFIX}${read.holder?.pid ?? 0}-${read.holder?.startedAt ?? read.writtenAt}`));
        const linked = this.link(stale);
        if (linked === 'exists') {
            return IN_PROGRESS;
        }
        if (linked === 'gone') {
            return this.again(pid, version, round);
        }
        if (this.contentOf(stale) !== read.content) {
            rmSync(stale, { force: true });
            return this.held();
        }
        unlinkSync(this.path);
        const created = this.create(pid, version);
        unlinkSync(stale);
        return created === 'created' ? ACQUIRED : this.held();
    }

    private link(stale: FsPath): Linking {
        try {
            linkSync(this.path, stale);
            return 'linked';
        } catch (error) {
            const code = parseErrorCode(error);
            if (code === 'EEXIST') {
                return 'exists';
            }
            if (code === 'ENOENT') {
                return 'gone';
            }
            throw error;
        }
    }

    private contentOf(path: FsPath): Text | null {
        try {
            return textOf(readFileSync(path, 'utf8'));
        } catch {
            return null;
        }
    }

    private held(): LockAnswer {
        return { kind: 'held', holder: this.liveHolder() };
    }

    private create(pid: Pid, version: Text | null): Creation {
        let fd = 0;
        try {
            fd = openSync(this.path, 'wx');
        } catch (error) {
            if (parseErrorCode(error) === 'EEXIST') {
                return 'exists';
            }
            throw error;
        }
        try {
            writeSync(fd, `${pid}\n${version ?? ''}\n${Math.trunc(this.deps.now())}\n${this.deps.bootId() ?? ''}\n`);
        } finally {
            closeSync(fd);
        }
        return 'created';
    }

    private read(): LockRead | null {
        try {
            const raw = readFileSync(this.path, 'utf8');
            const content = parseText(raw);
            const writtenAt = instant(Math.trunc(statSync(this.path).mtimeMs));
            return content.kind === 'ok' ? { content: content.value, holder: holderOf(content.value), writtenAt } : null;
        } catch {
            return null;
        }
    }

    private clearLeftovers(): void {
        let names: string[] = [];
        try {
            names = readdirSync(this.root);
        } catch {
            return;
        }
        for (const name of names.filter((entry) => entry.startsWith(STALE_PREFIX))) {
            const path = join(this.root, name);
            try {
                if (statSync(path).ctimeMs < this.deps.now() - LEFTOVER_MS) {
                    unlinkSync(path);
                }
            } catch { }
        }
    }
}
