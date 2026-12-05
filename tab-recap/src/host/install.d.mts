export type InstallMode = 'compiled' | 'source';

export interface Install {
    readonly mode: InstallMode;
    readonly root: string;
    readonly execPath: string;
}

export type LaunchKind = 'daemon' | 'column' | 'setup' | 'compact';

export interface LaunchLine {
    readonly command: string;
    readonly args: readonly string[];
}

export interface RunningFacts {
    readonly url?: string;
    readonly execPath?: string;
    readonly root?: string;
}

export const LAUNCHERS: Readonly<Record<LaunchKind, string>>;
export function installOf(running?: RunningFacts): Install;
export function ownLine(install: Install, kind: LaunchKind | 'command', args?: readonly string[]): LaunchLine;
export function runLine(root: string, kind: LaunchKind | 'command', args?: readonly string[]): LaunchLine;
export function handOverLine(launcher: string, word: string, present?: (path: string) => boolean): LaunchLine;
export function launcherOf(install: Install): string;
