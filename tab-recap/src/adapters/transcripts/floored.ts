import { AsyncLocalStorage } from 'node:async_hooks';
import { TranscriptRegistry, duration, grewOf, instant } from '@stateforge-labs/session-ledger';
import type { ChunkResult, Clock, Count, Duration, Instant, LegacySessionReader as SessionReader, Position, SourcePath } from '@stateforge-labs/session-ledger';
import type { HarnessKind, ScopeId } from '#src/recap/domain/ids.ts';
import type { SessionShare } from '#src/ports/session-history.ts';

export const FLOOR_LEASE_MS: Duration = duration(10 * 60 * 1000);

const NO_SOURCE = '';

export interface Reservation {
    readonly holder: ScopeId;
    readonly until: Instant;
    end: Position | null;
}

export interface ShareSetting {
    readonly sessionShare: SessionShare;
}

export class ReadReservations {
    private readonly held = new Map<HarnessKind, Map<SourcePath, Reservation>>();

    blockerOf(agent: HarnessKind, source: SourcePath, tab: ScopeId, was: Position, now: Instant): Reservation | null {
        const found = this.of(agent).get(source);
        if (found === undefined) return null;
        if (now >= found.until) {
            this.of(agent).delete(source);
            return null;
        }
        return found.holder !== tab && (found.end === null || was.cursor < found.end.cursor) ? found : null;
    }

    take(agent: HarnessKind, source: SourcePath, tab: ScopeId, now: Instant): Reservation {
        const taken: Reservation = { holder: tab, until: instant(now + FLOOR_LEASE_MS), end: null };
        this.of(agent).set(source, taken);
        return taken;
    }

    settle(agent: HarnessKind, source: SourcePath, taken: Reservation, chunk: ChunkResult | null): void {
        const book = this.of(agent);
        if (book.get(source) !== taken) return;
        if (chunk === null || chunk.kind !== 'chunk' || chunk.entries.length === 0) {
            book.delete(source);
            return;
        }
        taken.end = chunk.position;
    }

    release(agent: HarnessKind, source: SourcePath, cursor: Count): void {
        const book = this.of(agent);
        const found = book.get(source);
        if (found !== undefined && found.end !== null && cursor >= found.end.cursor) {
            book.delete(source);
        }
    }

    private of(agent: HarnessKind): Map<SourcePath, Reservation> {
        const book = this.held.get(agent) ?? new Map<SourcePath, Reservation>();
        this.held.set(agent, book);
        return book;
    }
}

export interface FloorReads {
    readonly reservations: ReadReservations;
    floorOf(tab: ScopeId, agent: HarnessKind, source: SourcePath): Position | null;
}

const noGrowthAt = (was: Position): ChunkResult => ({ kind: 'chunk', entries: [], title: null, lastPrompt: null, harnessRecap: null, notes: [], position: was, grew: grewOf(false), more: false });

export class FlooredRegistry extends TranscriptRegistry {
    private readonly inner: TranscriptRegistry;
    private readonly floors: FloorReads;
    private readonly settings: () => ShareSetting;
    private readonly clock: Clock;
    private readonly wrapped = new Map<SessionReader, SessionReader>();
    private readonly scopes = new AsyncLocalStorage<ScopeId>();

    constructor(inner: TranscriptRegistry, floors: FloorReads, settings: () => ShareSetting, clock: Clock) {
        super(new Map(), null, inner.unavailableReason.bind(inner));
        this.inner = inner;
        this.floors = floors;
        this.settings = settings;
        this.clock = clock;
    }

    override exact(kind: HarnessKind): SessionReader | undefined {
        const reader = this.inner.exact(kind);
        if (reader === undefined) return undefined;
        const kept = this.wrapped.get(reader) ?? this.floored(reader);
        this.wrapped.set(reader, kept);
        return kept;
    }

    override readerFor(kind: HarnessKind): SessionReader | undefined {
        return this.exact(kind) ?? this.inner.readerFor(kind);
    }

    private floored(reader: SessionReader): SessionReader {
        return {
            agent: reader.agent,
            inFlight: reader.inFlight,
            locate: (session) => {
                this.scopes.enterWith(session.scope);
                return reader.locate(session);
            },
            read: (source, was, budget) => this.read(reader, source, was, budget),
            latestPrompt: (source, budget) => reader.latestPrompt(source, budget),
            ...(reader.carry === undefined ? {} : { carry: reader.carry.bind(reader) }),
            ...(reader.observed === undefined ? {} : { observed: reader.observed.bind(reader) }),
        };
    }

    private async read(reader: SessionReader, source: SourcePath, was: Position, budget: Count): Promise<ChunkResult> {
        const tab = this.scopes.getStore();
        if (tab === undefined || source === NO_SOURCE || this.settings().sessionShare === 'off') {
            return reader.read(source, was, budget);
        }
        const book = this.floors.reservations;
        const now = this.clock.now();
        if (book.blockerOf(reader.agent, source, tab, was, now) !== null) {
            return noGrowthAt(was);
        }
        const floor = this.floors.floorOf(tab, reader.agent, source);
        const taken = book.take(reader.agent, source, tab, now);
        const start = floor !== null && floor.cursor > was.cursor ? floor : was;
        try {
            const chunk = await reader.read(source, start, budget);
            book.settle(reader.agent, source, taken, chunk);
            return chunk;
        } catch (error) {
            book.settle(reader.agent, source, taken, null);
            throw error;
        }
    }
}
