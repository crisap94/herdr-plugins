import { dirname, join } from 'node:path';
import type { CliDeps, CliEnv, CliIo } from './cli-ports.ts';

export interface DesktopRoots {
    readonly root: string;
    readonly state: string;
}

export interface DesktopContext {
    readonly roots: DesktopRoots;
    readonly env: CliEnv;
    readonly io: CliIo;
    readonly deps: CliDeps;
}

const filled = (value: string | undefined): string | null => (value === undefined || value === '' ? null : value);

export function desktopRootsOf(env: CliEnv, fallback: () => string): DesktopRoots {
    const given = filled(env['TAB_RECAP_STATE']);
    const root = filled(env['TAB_RECAP_ROOT']) ?? (given === null ? fallback() : dirname(given));
    return { root, state: given ?? join(root, 'desktop') };
}

export const desktopEnvOf = (env: CliEnv, roots: DesktopRoots): CliEnv => ({ ...env, TAB_RECAP_STATE: roots.root, TAB_RECAP_GUI_DIR: roots.state });
