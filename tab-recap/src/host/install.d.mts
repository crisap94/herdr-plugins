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

export type Presence = 'present' | 'absent';

export interface LaunchLine {
    readonly command: FsPath;
    readonly args: readonly Text[];
}

export interface RunningFacts {
    readonly url?: Text;
    readonly execPath?: FsPath;
    readonly root?: FsPath;
}

export const LAUNCHERS: Readonly<Record<LaunchKind, FsPath>>;
export function installOf(running?: RunningFacts): Install;
export function ownLine(install: Install, kind: LaunchKind | 'command', args?: readonly Text[]): LaunchLine;
export function runLine(root: URL, kind: LaunchKind | 'command', args?: readonly Text[], install?: Install): LaunchLine;
export function handOverLine(launcher: FsPath, word: HandOverWord, present?: (path: FsPath) => Presence, install?: Install): LaunchLine;
export function launcherOf(install: Install): FsPath;
export function runtimeOf(install: Install): FsPath;
