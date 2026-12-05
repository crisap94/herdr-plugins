import { countOf, instant, isUnknown, textOf, WRITER_CLOSES, type Clock, type Fact, type Instant, type Section, type Text } from '@stateforge-labs/session-ledger';
import type { AgentCaller, ProposalRecord, Proposals } from '#src/ports/agent-tools.ts';
import type { FeedCursors, FeedFacts, FeedRestore } from '#src/ports/change-feed.ts';
import type { SessionId } from '#src/recap/domain/ids.ts';
import { feedTextOf, type FeedItem } from '#src/recap/domain/feed.ts';
import { SHORT_ID_MARK, shortIdsOf } from '#src/recap/domain/short-id.ts';
import { AGENT_LIMITS } from '#src/wire/agent/contract.ts';
import { HOOK_LIMITS } from '#src/wire/hooks/contract.ts';

export type FeedMode = 'on' | 'off';

type Change = 'closed' | 'added' | 'none';

type Ordering = -1 | 0 | 1;

type Names = ReadonlyMap<Fact['id'], Text>;

export interface ChangeFeedDeps {
    readonly cursors: FeedCursors;
    readonly facts: FeedFacts;
    readonly proposals: Pick<Proposals, 'decidedSince'>;
    readonly restore: FeedRestore;
    readonly restoreMode: () => FeedMode;
    readonly clock: Clock;
}

const KEEP_CURSORS_MS = 30 * 24 * 60 * 60 * 1000;
const QUIET_SECTIONS: ReadonlySet<Section> = new Set<Section>(['goal', 'now']);
const NEWS_CLOSES: ReadonlySet<string> = new Set<string>(WRITER_CLOSES);

const bareOf = (id: Text): Text => textOf((id.startsWith(SHORT_ID_MARK) ? id.slice(SHORT_ID_MARK.length) : id).toLowerCase());

const changeOf = (fact: Fact, since: Instant): Change => {
    if (fact.state === 'closed') {
        const news = fact.closedAt !== null && fact.closedAt > since && fact.closedWhy !== null && NEWS_CLOSES.has(fact.closedWhy);
        return news ? 'closed' : 'none';
    }
    return fact.lastAt > since && !QUIET_SECTIONS.has(fact.section) ? 'added' : 'none';
};

const stampOf = (fact: Fact): Instant => (fact.state === 'closed' && fact.closedAt !== null ? fact.closedAt : fact.lastAt);

const byStamp = (a: Fact, b: Fact): Ordering => {
    if (stampOf(a) === stampOf(b)) {
        return 0;
    }
    return stampOf(a) < stampOf(b) ? -1 : 1;
};

const verdictItem = (record: ProposalRecord, facts: readonly Fact[], names: Names): FeedItem | null => {
    if (record.verdict === 'pending') {
        return null;
    }
    const { draft } = record;
    if (draft.kind === 'add') {
        return { kind: 'verdict', proposal: record.shortId, asks: 'add', subject: draft.text, verdict: record.verdict, reason: record.reason };
    }
    const named = facts.find((fact) => bareOf(names.get(fact.id) ?? textOf('')) === bareOf(draft.fact));
    return { kind: 'verdict', proposal: record.shortId, asks: 'close', subject: named?.text ?? draft.fact, verdict: record.verdict, reason: record.reason };
};

const factItem = (fact: Fact, names: Names): FeedItem | null => {
    const id = names.get(fact.id);
    if (id === undefined) {
        return null;
    }
    if (fact.state === 'closed' && fact.closedWhy !== null) {
        return { kind: 'closed', fact: id, why: fact.closedWhy, text: fact.text };
    }
    return { kind: 'added', fact: id, section: fact.section, text: fact.text };
};

export class ChangeFeed {
    private readonly deps: ChangeFeedDeps;

    constructor(deps: ChangeFeedDeps) {
        this.deps = deps;
    }

    started(session: SessionId): void {
        const now = this.deps.clock.now();
        const known = this.deps.cursors.read(session);
        this.deps.cursors.write(session, { since: known === null ? now : known.since, restore: 'pending' }, now);
        this.deps.cursors.forgetBefore(instant(now - KEEP_CURSORS_MS));
    }

    prompted(caller: AgentCaller): Text | null {
        const { cursors, restoreMode, restore, clock } = this.deps;
        const now = clock.now();
        const cursor = cursors.read(caller.session);
        if (cursor === null) {
            cursors.write(caller.session, { since: now, restore: 'done' }, now);
            return null;
        }
        if (cursor.restore === 'pending') {
            const text = restoreMode() === 'on' ? restore.restored(caller) : null;
            cursors.write(caller.session, { since: now, restore: 'done' }, now);
            return text === null || text === '' ? null : text;
        }
        const items = this.itemsSince(caller, cursor.since);
        if (items === null) {
            return null;
        }
        cursors.write(caller.session, { since: now, restore: 'done' }, now);
        return feedTextOf(items, countOf(HOOK_LIMITS.feedBytes));
    }

    private itemsSince(caller: AgentCaller, since: Instant): readonly FeedItem[] | null {
        const facts = this.deps.facts.of(caller);
        if (isUnknown(facts)) {
            return null;
        }
        const names = shortIdsOf(facts.map((fact) => fact.id), countOf(AGENT_LIMITS.shortIdHex));
        const decided = this.deps.proposals.decidedSince(caller, since);
        const applied = new Set(decided.flatMap((record) => (record.appliedFact === null ? [] : [record.appliedFact])));
        const changed = facts.filter((fact) => !applied.has(fact.id) && changeOf(fact, since) !== 'none').toSorted(byStamp);
        const verdicts = decided.map((record) => verdictItem(record, facts, names));
        const changes = changed.map((fact) => factItem(fact, names));
        return [...verdicts, ...changes].filter((item): item is FeedItem => item !== null);
    }
}
