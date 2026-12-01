import type { Count, Text } from '@stateforge-labs/session-ledger';
import type { Pid } from '#src/recap/domain/pid.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';

export type HostShown = 'connected' | 'blind' | 'off' | 'blocked';

export interface HostMessages { readonly offTerminalOnly: (pid: Pid) => Text; readonly offDesktopOnly: (pid: Pid) => Text; readonly status: (host: RecapHostName, state: HostShown, pid: Pid | null) => Text; readonly mergeBlocked: (table: Text, why: Text, path: Text) => Text; readonly rollback: (path: Text, takenAt: Text) => Text; readonly noRollback: Text }

export interface RollbackMessages {
    readonly stopFirst: Text;
    readonly nothing: Text;
    readonly done: (path: Text, version: Count, takenAt: Text, setAside: Text) => Text;
    readonly reinstall: Text;
    readonly refusedCopy: (why: Text) => Text;
}

export interface SharedMessages { readonly task: (name: Text, from: Text) => Text; readonly fromTerminal: Text; readonly fromDesktop: Text; readonly fromTab: (tab: ScopeId) => Text; readonly more: (n: Count) => Text }
