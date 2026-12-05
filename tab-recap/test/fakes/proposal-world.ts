import { countOf, duration, instant, isUnknown, must, textOf, usdOf, type Fact, type Duration, type Instant, type Operation, type Text } from '@stateforge-labs/session-ledger';
import { fakeOutput } from '@stateforge-labs/harness-adapters/testing';
import { ReviewedProposals } from '#src/adapters/agent/proposals.ts';
import { StoreCallerSource } from '#src/adapters/agent/caller-source.ts';
import { HarnessReviewer } from '#src/adapters/job/proposal-reviewer.ts';
import type { Store } from '#src/adapters/db/database.ts';
import type { AgentCaller, ProposalDraft, ProposalRecord, Submitted } from '#src/ports/agent-tools.ts';
import type { ReviewAnswer, Reviewers } from '#src/ports/proposal-review.ts';
import { shownOf } from '#src/recap/application/proposal-facts.ts';
import { ProposalReview, type ReviewDeps } from '#src/recap/application/proposal-review.ts';
import type { Evidence } from '#src/recap/application/proposal-review-input.ts';
import { paneIdOf, parseSessionId, tabIdOf, type ScopeId } from '#src/recap/domain/ids.ts';
import { AGENT_LIMITS } from '#src/wire/agent/contract.ts';
import { choice, fakeRuntime, libraryHarness } from '#test/fakes/harness-runtime.ts';
import { cursor, memoryStore, recordOps } from '#test/db/support.ts';
import { tabId } from '#test/support/ids.ts';
import { ManualTime } from '#test/support/manual-time.ts';

export const TAB = 'w1:t1';
export const PANE = 'w1:p1';
export const NOW = Date.parse('2026-12-04T15:00:00Z');

export interface Verdict {
    readonly verdict: 'accepted' | 'rejected' | 'asked';
    readonly reason: string;
}

export interface Held {
    release(): void;
}

export interface World {
    readonly store: Store;
    readonly time: ManualTime;
    readonly proposals: ReviewedProposals;
    readonly caller: AgentCaller;
    readonly documents: string[];
    readonly republished: ScopeId[];
    readonly logs: string[];
    readonly reviewerOff: { value: boolean };
    readonly held: { latch: Promise<void> | null; during: (() => void) | null };
    facts(): readonly Fact[];
    factNamed(text: string): Fact;
    shortOf(text: string): Text;
    submit(draft: ProposalDraft, wait?: Duration): Promise<Submitted>;
    release(): void;
    settled(): Promise<void>;
}

export const ADD = (section: 'goal' | 'now' | 'needs' | 'done' | 'decisions' | 'next' | 'rules', text: string, why: string | null = null): Operation =>
    ({ op: 'add', section, text: textOf(text), why: why === null ? null : textOf(why), ref: null, at: instant(NOW - 3_600_000), agent: null });

export const SEED: readonly Operation[] = [
    ADD('goal', 'Ship the login rewrite'),
    ADD('needs', 'Which branch should the release ship from?'),
    ADD('next', 'Write the migration for sessions'),
    ADD('decisions', 'Keep sessions in SQLite', 'one file to back up'),
];

export const said = (verdict: Verdict['verdict'], reason: string): string => JSON.stringify({ verdict, reason });

const MIN = 60_000;

function gated(reviewer: Reviewers, held: World['held']): Reviewers {
    return {
        backend: reviewer.backend,
        review: async (document): Promise<ReviewAnswer> => {
            if (held.latch !== null) {
                await held.latch;
            }
            held.during?.();
            return reviewer.review(document);
        },
    };
}

const SHIPPING: Evidence = { kind: 'turns', entries: [{ role: 'user', text: textOf('Ship from release/2.1, not main.'), at: instant(NOW - 5 * MIN) }] };

export function proposalWorld(answers: readonly string[], seed: readonly Operation[] = SEED, evidence: ReviewDeps['recent'] = (): Promise<Evidence> => Promise.resolve(SHIPPING)): World {
    const time = new ManualTime(instant(NOW));
    const store = memoryStore({ now: () => instant(time.clock.now()) });
    recordOps(store, {
        scope: tabId(TAB), at: instant(NOW - 30 * MIN), cause: 'requested', backend: textOf('claude'), language: textOf('en'), costUsd: usdOf(0), error: null,
        sessions: [cursor(PANE)], tasks: [{ id: textOf('t1'), name: textOf('Login'), sessions: [paneIdOf(PANE)] }], ops: [{ task: textOf('t1'), ops: seed }],
    });
    const runtime = fakeRuntime({ scripts: { codex: answers.map((text) => fakeOutput({ text })) } });
    const reviewer = new HarnessReviewer(libraryHarness(runtime, 'codex', 1_000), choice('gpt-test', 'medium'));
    const held: World['held'] = { latch: null, during: null };
    const reviewerOff = { value: false };
    const documents: string[] = [];
    const logs: string[] = [];
    const republished: ScopeId[] = [];
    const recording: Reviewers = { backend: reviewer.backend, review: (document): Promise<ReviewAnswer> => { documents.push(document); return reviewer.review(document); } };
    const reviewers = gated(recording, held);
    const now = (): Instant => instant(time.clock.now());
    const source = new StoreCallerSource({ records: store.records, ledger: store.ledger, now });
    const review = new ProposalReview({
        rows: store.proposals, source, reviewer: (): Reviewers => reviewers, recent: evidence,
        stories: store.stories, additions: store.additions, republish: (scope): void => { republished.push(scope); }, now, language: (): Text => textOf('en'), zone: (): Text => textOf('UTC'), log: (line): void => { logs.push(line); },
    });
    const limits = { pendingPerSession: countOf(AGENT_LIMITS.pendingPerSession), roundsPerProposal: countOf(AGENT_LIMITS.roundsPerProposal), reviewsPerHour: countOf(AGENT_LIMITS.reviewsPerHour), argumentChars: countOf(AGENT_LIMITS.argumentChars) };
    const proposals = new ReviewedProposals({ rows: store.proposals, source, limits, now, review, reviewer: (): Reviewers | null => (reviewerOff.value ? null : reviewers), timers: time.timers });
    const caller: AgentCaller = { kind: 'caller', view: tabIdOf(TAB), pane: paneIdOf(PANE), session: must(parseSessionId('s-one')), scope: tabIdOf(TAB), key: paneIdOf(PANE), sessionCheck: 'matched' };
    const facts = (): readonly Fact[] => {
        const read = source.factsOf(caller);
        if (isUnknown(read)) {
            throw new Error('the facts are not readable');
        }
        return [...read.open, ...read.closed];
    };
    const factNamed = (text: string): Fact => {
        const found = facts().find((fact) => fact.text === text);
        if (found === undefined) {
            throw new Error(`no fact "${text}"`);
        }
        return found;
    };
    return {
        store, time, proposals, caller, documents, republished, logs, held, reviewerOff, facts, factNamed,
        shortOf: (text): Text => shownOf({ open: facts().filter((fact) => fact.state === 'open'), closed: facts().filter((fact) => fact.state === 'closed') }).find((shown) => shown.fact.text === text)?.short ?? textOf('#none'),
        submit: (draft, wait = duration(AGENT_LIMITS.verdictWaitMs)): Promise<Submitted> => proposals.submit(caller, draft, wait),
        release: (): void => { held.latch = null; },
        settled: async (): Promise<void> => {
            for (let turn = 0; turn < 200 && proposals.of(caller).some((record) => record.verdict === 'pending'); turn += 1) {
                await new Promise<void>((resolve) => { setImmediate(resolve); });
            }
        },
    };
}

export const closeOf = (fact: Text, why: 'done' | 'answered' | 'wrong' | 'superseded', argument = 'It is finished.', replyTo: Text | null = null): ProposalDraft => ({ kind: 'close', fact, why, argument: textOf(argument), replyTo });

export const addOf = (section: 'needs' | 'decisions' | 'next' | 'now' | 'links' | 'done', text: string, why: string | null = null, argument = 'It matters.', replyTo: Text | null = null): ProposalDraft =>
    ({ kind: 'add', section, text: textOf(text), why: why === null ? null : textOf(why), argument: textOf(argument), replyTo });

export const recordOf = (submitted: Submitted): ProposalRecord => {
    if (submitted.kind !== 'decided' && submitted.kind !== 'pending') {
        throw new Error(`no record: ${submitted.kind}`);
    }
    return submitted.record;
};

const nothing = (): void => undefined;

export const hold = (world: World): Held => {
    let release = nothing;
    world.held.latch = new Promise<void>((resolve) => { release = resolve; });
    return { release: (): void => { release(); world.release(); } };
};
