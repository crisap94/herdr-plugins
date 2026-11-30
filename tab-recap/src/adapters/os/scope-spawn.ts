import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { must, parseText, textOf, type Directory, type Instant, type Text } from '@stateforge-labs/session-ledger';
import type { Presence } from '#src/recap/domain/presence.ts';
import type { StarterEnv } from './hosts-file.ts';

export interface SpawnLine {
    readonly command: Text;
    readonly args: readonly Text[];
}

export type Scoping = 'off' | 'scoped' | 'unscoped';

export interface ScopedLine {
    readonly line: SpawnLine;
    readonly scoping: Scoping;
}

const SYSTEMD_RUN = must(parseText('systemd-run'));
const SCOPE_FLAGS = ['--user', '--scope', '--quiet', '--collect'];
const PROBE_MS = 2_000;

export const NOT_SCOPED: Text = must(parseText("not in a systemd scope: stopping the starter's unit may stop the daemon"));

function probed(env: StarterEnv): Presence {
    try {
        const ran = spawnSync(SYSTEMD_RUN, [...SCOPE_FLAGS, 'true'], { env, stdio: 'ignore', timeout: PROBE_MS });
        return ran.error === undefined && ran.status === 0 ? 'present' : 'absent';
    } catch {
        return 'absent';
    }
}

const unitOf = (root: Directory, now: Instant): Text => textOf(`--unit=tab-recap-${createHash('sha256').update(root).digest('hex').slice(0, 8)}-${now}`);

export type ScopeProbe = (env: StarterEnv) => Presence;

export const systemProbe: ScopeProbe = probed;

export function scopedLine(line: SpawnLine, root: Directory, env: StarterEnv, now: Instant, probe: ScopeProbe = systemProbe): ScopedLine {
    if (env['TAB_RECAP_SCOPE'] === 'off') {
        return { line, scoping: 'off' };
    }
    if (probe(env) === 'absent') {
        return { line, scoping: 'unscoped' };
    }
    return { line: { command: SYSTEMD_RUN, args: [...SCOPE_FLAGS, unitOf(root, now), '--', line.command, ...line.args].map((word) => textOf(word)) }, scoping: 'scoped' };
}
