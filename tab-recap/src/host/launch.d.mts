import type { Host } from './bun-host.d.mts';

export type LauncherKind = 'pane' | 'daemon' | 'command';

export interface LaunchSignals {
    on(event: 'SIGTERM', listener: () => void): unknown;
}

export interface LaunchSeams {
    readonly host?: Host;
    readonly argv?: readonly string[];
    readonly exit?: (code: number) => unknown;
    readonly signals?: LaunchSignals;
    readonly stdout?: { write(text: string): unknown };
    readonly stderr?: { write(text: string): unknown };
}

export function launch(kind: LauncherKind, entry: string, seams?: LaunchSeams): Promise<void>;
