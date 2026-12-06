import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { must, parseText, textOf, type Directory, type Instant, type Text } from '@stateforge-labs/session-ledger';
import type { Presence } from '#src/recap/domain/presence.ts';
import type { StarterEnv } from './hosts-file.ts';

export interface SpawnLine {
    readonly command: Text;
    readonly args: readonly Text[];
}

export type Scoping = 'off' | 'service' | 'unscoped';

export interface ScopeRequest {
    readonly line: SpawnLine;
    readonly root: Directory;
    readonly env: StarterEnv;
    readonly now: Instant;
    readonly plugin: Directory;
    readonly log: Text;
}

export interface ScopedLine {
    readonly line: SpawnLine;
    readonly scoping: Scoping;
}

const SYSTEMD_RUN = must(parseText('systemd-run'));
const SERVICE_FLAGS = ['--user', '--quiet', '--collect'];
const RESTART_FLAGS = ['--property=Restart=on-failure', '--property=RestartSec=5', '--property=StartLimitIntervalSec=120', '--property=StartLimitBurst=5'];
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const PROBE_MS = 2_000;

export const NOT_A_SERVICE: Text = must(parseText("not in a systemd user service: the end of the tool that started the daemon may stop the daemon"));
export const SERVICE_DID_NOT_START: Text = must(parseText("the systemd user service did not start the daemon: the starter starts the daemon directly"));

function probed(env: StarterEnv): Presence {
    try {
        const ran = spawnSync(SYSTEMD_RUN, [...SERVICE_FLAGS, 'true'], { env, stdio: 'ignore', timeout: PROBE_MS });
        return ran.error === undefined && ran.status === 0 ? 'present' : 'absent';
    } catch {
        return 'absent';
    }
}

const unitOf = (root: Directory, now: Instant): Text => textOf(`--unit=tab-recap-${createHash('sha256').update(root).digest('hex').slice(0, 8)}-${now}`);

export type ScopeProbe = (env: StarterEnv) => Presence;

export const systemProbe: ScopeProbe = probed;

const settable = (env: StarterEnv): Text[] => Object.entries(env).filter(([name, value]) => ENV_NAME.test(name) && value !== undefined && !/[\0\n]/.test(value)).map(([name]) => textOf(`--setenv=${name}`));

const serviceArgs = (request: ScopeRequest): Text[] => [
    ...SERVICE_FLAGS.map((flag) => textOf(flag)),
    unitOf(request.root, request.now),
    textOf(`--working-directory=${request.plugin}`),
    textOf(`--property=StandardOutput=append:${request.log}`),
    textOf(`--property=StandardError=append:${request.log}`),
    textOf('--property=KillMode=process'),
    ...RESTART_FLAGS.map((flag) => textOf(flag)),
    ...settable(request.env),
    textOf('--'),
    request.line.command,
    ...request.line.args,
];

export function scopedLine(request: ScopeRequest, probe: ScopeProbe = systemProbe): ScopedLine {
    if (request.env['TAB_RECAP_SCOPE'] === 'off') {
        return { line: request.line, scoping: 'off' };
    }
    if (probe(request.env) === 'absent') {
        return { line: request.line, scoping: 'unscoped' };
    }
    return { line: { command: SYSTEMD_RUN, args: serviceArgs(request) }, scoping: 'service' };
}
