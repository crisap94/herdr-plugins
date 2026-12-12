import { beginCompact, type CompactStart } from '#src/recap/application/compact-start.ts';
import { parseLine, parseMessage, type Line } from '#src/daemon/slots.ts';
import type { Done } from '#src/ports/columns.ts';
import type { CommandResult, DaemonCommands } from '#src/ports/daemon-commands.ts';
import { must, textOf, unknown } from '@stateforge-labs/session-ledger';
import type { CompactNote } from '#src/recap/domain/compact-note.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import type { Presence } from '#src/recap/domain/presence.ts';
import type { Observation } from '#src/recap/domain/fold.ts';
import { parseText, type Text } from '@stateforge-labs/session-ledger';
import type { ErrorWord } from '#src/wire/api/index.ts';
import type { Intent } from '#src/wire/view/keys.ts';
import type { Role } from '#src/wire/view/protocol.ts';
import type { Launch } from './launch.ts';

export type Action = Extract<Intent, { readonly kind: 'refresh' | 'compact' | 'configure' | 'hide' | 'show-modal' }>;

export type { Launch };

export type EnvName = 'TAB_RECAP_TAB' | 'TAB_RECAP_COMPACT_DELAY_MS' | 'HERDR_PLUGIN_CONTEXT_JSON' | 'HERDR_TAB_ID' | 'TAB_RECAP_OPEN_DELAY_MS';

export type Env = Readonly<Partial<Record<EnvName, Text>>>;

export interface Connection {
    readonly role: Role;
    readonly tab: ScopeId;
    close(): void;
}

export type IntentSink = (action: Action, connection: Connection) => void;

export type IntentCommands = Pick<DaemonCommands, 'refresh' | 'toggleColumn' | 'compact'>;

export interface IntentParts {
    readonly commands?: () => IntentCommands | null;
    readonly isHidden?: (tab: ScopeId) => Presence;
    readonly observe: (observation: Observation) => void;
    readonly show: (tab: ScopeId) => Promise<Done>;
    readonly compact: CompactStart;
    readonly compactNote: () => CompactNote;
    readonly launch: (launch: Launch) => void;
    readonly log: (line: Line) => void;
}

type Label = 'show' | 'compact' | 'refresh' | 'hide';

function doneOf<T, R extends ErrorWord>(answer: Promise<CommandResult<T, R>>): Promise<Done> {
    return answer.then((result): Done => {
        if (result.kind === 'ok') { return { kind: 'done' }; }
        return result.kind === 'refused' ? unknown({ why: 'not-found', what: textOf(result.reason) }) : result;
    });
}

interface Pending {
    readonly label: Label;
    readonly done: Promise<Done>;
}

function pendingOf(parts: IntentParts, action: Action, connection: Connection): Pending | null {
    const commands = parts.commands?.() ?? null;
    if (commands === null) { return null; }
    switch (action.kind) {
        case 'refresh':
            return { label: 'refresh', done: doneOf(commands.refresh(connection.tab)) };
        case 'hide':
            return { label: 'hide', done: parts.isHidden?.(connection.tab) === 'present' ? Promise.resolve({ kind: 'done' }) : doneOf(commands.toggleColumn(connection.tab)) };
        case 'compact':
            return connection.role === 'modal' ? null : { label: 'compact', done: doneOf(commands.compact({ tab: connection.tab, pane: null, note: null, origin: 'operator' })) };
        default:
            return null;
    }
}

export function launchEnv(launch: Launch): Env {
    if (launch.kind === 'compact') {
        return { TAB_RECAP_TAB: must(parseText(launch.tab)), TAB_RECAP_COMPACT_DELAY_MS: must(parseText('400')) };
    }
    return { HERDR_PLUGIN_CONTEXT_JSON: must(parseText('')), HERDR_TAB_ID: must(parseText(launch.tab)), TAB_RECAP_OPEN_DELAY_MS: must(parseText(launch.role === 'modal' ? '400' : '0')) };
}

function compactOf(parts: IntentParts, connection: Connection): Promise<Done> | null {
    if (connection.role === 'modal') {
        parts.launch({ kind: 'compact', tab: connection.tab });
        connection.close();
        return null;
    }
    return beginCompact(connection.tab, null, undefined, parts.compactNote(), parts.compact);
}

function configure(parts: IntentParts, connection: Connection): void {
    parts.launch({ kind: 'configure', tab: connection.tab, role: connection.role });
    if (connection.role === 'modal') {
        connection.close();
    }
}

export function runIntent(parts: IntentParts): IntentSink {
    const settle = async (label: Label, pending: Promise<Done>): Promise<void> => {
        try {
            const done = await pending;
            if (done.kind === 'unknown') {
                parts.log(parseLine(`${label}: ${done.why.why}`));
            }
        } catch (error: unknown) {
            parts.log(parseLine(`${label}: ${parseMessage(error)}`));
        }
    };
    return (action, connection) => {
        const pending = pendingOf(parts, action, connection);
        if (pending !== null) {
            void settle(pending.label, pending.done);
            return;
        }
        switch (action.kind) {
            case 'refresh':
                parts.observe({ kind: 'requested', tab: connection.tab });
                return;
            case 'hide':
                parts.observe({ kind: 'visibility', target: { tab: connection.tab }, hidden: true });
                return;
            case 'show-modal':
                void settle('show', parts.show(connection.tab));
                return;
            case 'compact': {
                const started = compactOf(parts, connection);
                if (started !== null) { void settle('compact', started); }
                return;
            }
            case 'configure':
                configure(parts, connection);
                return;
        }
    };
}
