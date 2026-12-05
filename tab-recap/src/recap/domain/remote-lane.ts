import { err, must, ok, type Result } from '@stateforge-labs/session-ledger';
import type { ParseFailure } from '@stateforge-labs/session-ledger';
import { parseNonEmptyText, type NonEmptyText } from '@stateforge-labs/session-ledger';
import { parsePaneId, type SessionKey } from './ids.ts';
import type { Presence } from './presence.ts';

const SEPARATOR = '/';

export interface RemoteLane {
    readonly machine: NonEmptyText;
    readonly terminal: SessionKey;
}

export function parseRemoteLane(input: unknown): Result<RemoteLane, ParseFailure> {
    const text = parseNonEmptyText(input);
    if (text.kind === 'err') {
        return text;
    }
    const cut = text.value.lastIndexOf(SEPARATOR);
    if (cut <= 0) {
        return err({ kind: 'out-of-range' });
    }
    const machine = parseNonEmptyText(text.value.slice(0, cut));
    const terminal = parsePaneId(text.value.slice(cut + SEPARATOR.length));
    if (machine.kind === 'err') {
        return machine;
    }
    if (terminal.kind === 'err') {
        return terminal;
    }
    return ok({ machine: machine.value, terminal: terminal.value });
}

export function remoteLaneOf(pane: SessionKey): RemoteLane | null {
    const parsed = parseRemoteLane(pane);
    return parsed.kind === 'ok' ? parsed.value : null;
}

export function isRemoteLane(pane: SessionKey): Presence {
    return remoteLaneOf(pane) === null ? 'absent' : 'present';
}

export function remotePaneId(lane: RemoteLane): SessionKey {
    return must(parsePaneId(`${lane.machine}${SEPARATOR}${lane.terminal}`));
}
