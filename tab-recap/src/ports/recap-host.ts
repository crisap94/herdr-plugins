import { err, ok, type Result } from '@stateforge-labs/session-ledger';
import type { ParseFailure, Text } from '@stateforge-labs/session-ledger';
import type { Informer } from '#src/recap/application/informer.ts';
import type { CurrentSession } from '#src/recap/application/lane-recent.ts';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import type { Fleet } from './fleet.ts';

export type RecapHostName = 'terminal' | 'desktop';

export const RECAP_HOST_NAMES: readonly RecapHostName[] = ['terminal', 'desktop'];

export type HostedId = ScopeId | SessionKey;

interface IdShape {
    readonly host: RecapHostName;
    readonly pattern: RegExp;
}

const ID_SHAPES: readonly IdShape[] = [
    { host: 'terminal', pattern: /^w[0-9A-Za-z]+:[pt][0-9A-Za-z]+$/ },
    { host: 'desktop', pattern: /^(?:t[0-9a-z]+|hc:.+)$/ },
];

export function hostOfIdShape(id: HostedId): RecapHostName | null {
    return ID_SHAPES.find((shape) => shape.pattern.test(id))?.host ?? null;
}

export function parseRecapHostName(input: unknown): Result<RecapHostName, ParseFailure> {
    if (typeof input !== 'string') {
        return err({ kind: 'not-a-string' });
    }
    const found = RECAP_HOST_NAMES.find((name) => name === input);
    return found === undefined ? err({ kind: 'out-of-range' }) : ok(found);
}

export function parseRecapHosts(input: Text | undefined): Result<readonly RecapHostName[], ParseFailure> {
    if (input === undefined) {
        return err({ kind: 'not-a-string' });
    }
    const words = input.split(',').map((word) => parseRecapHostName(word.trim()));
    const named = RECAP_HOST_NAMES.filter((name) => words.some((word) => word.kind === 'ok' && word.value === name));
    return named.length === 0 || words.some((word) => word.kind !== 'ok') ? err({ kind: 'out-of-range' }) : ok(named);
}

export interface TabOwners {
    ownerOf(tab: ScopeId): RecapHostName | null;
    owned(host: RecapHostName): ReadonlySet<ScopeId>;
    claim(tab: ScopeId, host: RecapHostName): void;
    claimUnowned(host: RecapHostName): void;
    claimWith<T>(tab: ScopeId, host: RecapHostName, work: () => T): T;
}

export interface RecapHostLive {
    readonly fleet: Fleet;
    readonly informer: Informer;
}

export interface RecapHost {
    readonly name: RecapHostName;
    readonly session: CurrentSession;
    fleet(): Fleet;
    live(): RecapHostLive | null;
    start(): Promise<void>;
    halt(): Promise<void>;
    release(): Promise<void>;
    stop(): Promise<void>;
    stopping(): Promise<void>;
}
