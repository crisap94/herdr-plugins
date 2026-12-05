import type { Text } from '@stateforge-labs/session-ledger';
import type { FsPath } from '../recap/domain/fs-path.ts';

export type InstallMode = 'compiled' | 'source';

export interface Install {
    readonly mode: InstallMode;
    readonly root: FsPath;
    readonly execPath: FsPath;
}

export type LaunchKind = 'daemon' | 'column' | 'setup' | 'compact';

export type HandOverWord = 'ensure';

export interface LaunchLine {
    readonly command: FsPath;
    readonly args: readonly Text[];
}

export interface RunningFacts {
    readonly url?: Text;
    readonly execPath?: FsPath;
    readonly root?: FsPath;
}

export type RuntimeEnv = Partial<Record<'TAB_RECAP_BUN', FsPath>>;

export const LAUNCHERS: Readonly<Record<LaunchKind, string>>;
export function installOf(running?: RunningFacts): Install;
export function ownLine(install: Install, kind: LaunchKind | 'command', args?: readonly Text[]): LaunchLine;
export function runLine(root: URL, kind: LaunchKind | 'command', args?: readonly Text[]): LaunchLine;
export function handOverLine(launcher: FsPath, word: HandOverWord, present?: (path: FsPath) => boolean, install?: Install): LaunchLine;
export function launcherOf(install: Install): FsPath;
export function runtimeOf(install: Install): FsPath | 'bun';
export function runtimeEnv(install: Install): RuntimeEnv;
