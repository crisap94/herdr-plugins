import { setTimeout as delay } from 'node:timers/promises';
import type { EnsureDeps } from './ensure-daemon.ts';
import type { Config } from '#src/daemon/config.ts';
import { SYSTEM_PROCESS_TABLE, type ProcessTable } from '#src/adapters/os/process-table.ts';

export type ExitCode = number;
export type CliEnv = Readonly<Record<string, string | undefined>>;

export interface CliIo {
    readonly out: (line: string) => void;
    readonly err: (line: string) => void;
}

export interface CliDeps {
    readonly ensure: Partial<EnsureDeps>;
    readonly kill: (pid: number, signal: NodeJS.Signals) => void;
    readonly sleep: (ms: number) => Promise<unknown>;
    readonly processes: ProcessTable;
}

export interface CliContext {
    readonly env: CliEnv;
    readonly io: CliIo;
    readonly deps: CliDeps;
    readonly config: Config;
}

export const systemIo: CliIo = {
    out: (line) => { console.log(line); },
    err: (line) => { console.error(line); },
};

export const systemDeps: CliDeps = {
    ensure: {},
    kill: (pid, signal) => { process.kill(pid, signal); },
    sleep: delay,
    processes: SYSTEM_PROCESS_TABLE,
};

const fieldOf = (parsed: unknown, key: string): unknown => (typeof parsed === 'object' && parsed !== null ? Reflect.get(parsed, key) : undefined);

export function currentPane(env: CliEnv): string | null {
    try {
        const parsed: unknown = JSON.parse(env['HERDR_PLUGIN_CONTEXT_JSON'] ?? '{}');
        const found = fieldOf(parsed, 'pane_id') ?? fieldOf(parsed, 'focused_pane_id');
        return typeof found === 'string' && found !== '' ? found : (env['HERDR_PANE_ID'] ?? null);
    } catch {
        return env['HERDR_PANE_ID'] ?? null;
    }
}

export function currentTab(env: CliEnv): string | null {
    const context = env['HERDR_PLUGIN_CONTEXT_JSON'];
    if (context !== undefined && context !== '') {
        try {
            const parsed: unknown = JSON.parse(context);
            const found = fieldOf(parsed, 'tab_id') ?? fieldOf(parsed, 'focused_tab_id');
            if (typeof found === 'string' && found !== '') {
                return found;
            }
        } catch { }
    }
    return env['HERDR_TAB_ID'] ?? null;
}
