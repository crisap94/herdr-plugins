import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Count } from '@stateforge-labs/session-ledger';
import type { Directory } from '@stateforge-labs/session-ledger';
import type { Instant } from '@stateforge-labs/session-ledger';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import { must } from '@stateforge-labs/session-ledger';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { textOf, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { API_FILE, API_VERSION } from './constants.ts';
import { writeAtomically } from '../os/atomic-file.ts';

export interface Discovery {
    readonly port: Count;
    readonly token: NonEmptyText;
    readonly startedAt: Instant;
    readonly socket?: Text;
}

export const SYSTEM_PID: Pid = must(parsePid(process.pid));

const OWNER_ONLY = 0o600;

export function writeDiscovery(dir: Directory, found: Discovery, self: Pid = SYSTEM_PID): void {
    writeAtomically(fsPathOf(join(dir, API_FILE)), textOf(JSON.stringify({ version: API_VERSION, port: found.port, token: found.token, pid: self, startedAt: found.startedAt, ...(found.socket === undefined ? {} : { socket: found.socket }) })), OWNER_ONLY);
}

export function removeDiscovery(dir: Directory, token: NonEmptyText): void {
    const path = join(dir, API_FILE);
    try {
        const current: unknown = JSON.parse(readFileSync(path, 'utf8'));
        const ours = typeof current === 'object' && current !== null && 'token' in current && current.token === token;
        if (ours) { rmSync(path, { force: true }); }
    } catch {
        return;
    }
}
