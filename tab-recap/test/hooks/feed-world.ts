import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { must, parseNonEmptyText, parseRestoreText, textOf, usdOf, instant, countOf, type Fact, type Instant, type Operation } from '@stateforge-labs/session-ledger';
import { startHookEndpoint, type HookEndpoint } from '#src/adapters/hooks/endpoint.ts';
import { createPreCompacts } from '#src/adapters/hooks/pre-compacts.ts';
import { feedModeOf, promptFeedOf } from '#src/adapters/hooks/prompt-feed.ts';
import { createReceiver } from '#src/adapters/hooks/receiver.ts';
import { createTurnEnds } from '#src/adapters/hooks/turn-ends.ts';
import type { Store } from '#src/adapters/db/database.ts';
import type { SlotContext, Switch } from '#src/daemon/slots.ts';
import type { FeedCursor } from '#src/ports/change-feed.ts';
import { sessionScopeOf } from '#src/ports/session-scopes.ts';
import type { AgentCaller, ProposalDraft, ProposalRecord, ProposalVerdict, Proposals } from '#src/ports/agent-tools.ts';
import { AnsweredByHand } from '#src/recap/application/need-answer.ts';
import { parseFsPath } from '#src/recap/domain/fs-path.ts';
import { parseSessionId, type ScopeId } from '#src/recap/domain/ids.ts';
import { laneFrom, type FollowedSession } from '#src/recap/domain/lane.ts';
import { laneStatus } from '#src/recap/domain/status.ts';
import { cursor, memoryStore, recordOps } from '#test/db/support.ts';
import { oneTask } from '#test/support.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { seenLane } from '#test/support/seen.ts';
import { realReview, type Reviewed } from './feed-review.ts';
import { postHook } from '#test/contracts/wire/fakes/fake-harness.ts';

export const TAB = tabId('w1:t1');
export const PANE = paneId('w1:p1');
const START = Date.parse('2026-12-04T10:00:00Z');

export interface Reply {
    readonly status: number;
    readonly context: string | null;
}

export interface ProposalSeed {
    readonly short: string;
    readonly draft: ProposalDraft;
    readonly verdict: ProposalVerdict;
    readonly reason: string | null;
    readonly appliedFact?: Fact['id'];
}

export interface FeedWorld {
    readonly store: Store;
    now(): number;
    advance(ms: number): void;
    mode(value: Switch, tools?: Switch): void;
    restoreMode(value: Switch): void;
    cursorOf(session: string): FeedCursor | null;
    herdrReports(session: string): void;
    sessionStart(session: string, source: 'startup' | 'clear' | 'resume' | 'compact'): Promise<Reply>;
    prompt(session: string): Promise<Reply>;
    writerRun(session: string, ops: readonly Operation[]): void;
    factsOf(session: string): readonly Fact[];
    operatorAnswers(session: string, fact: Fact): void;
    decide(seed: ProposalSeed): void;
    reviewed(said: readonly string[]): Reviewed;
    close(): Promise<void>;
}

export const adds = (section: 'needs' | 'decisions' | 'next', text: string): Operation =>
    ({ op: 'add', section, text: textOf(text), why: section === 'decisions' ? textOf('measured') : null, ref: null, at: null, agent: null });

const laneOf = (session: string): FollowedSession =>
    laneFrom(seenLane({ paneId: 'w1:p1', tabId: 'w1:t1', workspaceId: 'w1', agent: 'claude', status: laneStatus('idle'), session, cwd: '/work/repo' }));

const scopeOf = (session: string): ScopeId => sessionScopeOf(agentKind('claude'), must(parseSessionId(session)));

const contextOf = (body: string): string | null => {
    if (body === '') {
        return null;
    }
    const parsed: { hookSpecificOutput?: { additionalContext?: string } } = JSON.parse(body);
    return parsed.hookSpecificOutput?.additionalContext ?? null;
};

export async function feedWorld(): Promise<FeedWorld> {
    let at = START;
    const clock = { now: (): Instant => instant(at) };
    const store = memoryStore({ now: clock.now });
    store.scopes.enable();
    recordOps(store, { scope: TAB, at: instant(at), cause: 'requested', backend: textOf('fake'), language: textOf('en'), costUsd: usdOf(0), error: null, sessions: [], tasks: [], ops: [] });
    let current: FollowedSession | null = null;
    let feed: Switch = 'on';
    let tools: Switch = 'unset';
    let restoring: Switch = 'on';
    const settingOf = (key: string): Switch => {
        if (key === 'TAB_RECAP_HOOKS_RESTORE') {
            return restoring;
        }
        return key === 'TAB_RECAP_AGENT_TOOLS' ? tools : 'on';
    };
    const decided: ProposalRecord[] = [];
    const real: { proposals: Proposals | null } = { proposals: null };
    const factsIn = (session: string): readonly Fact[] => {
        const found = store.ledger.allOf({ scope: scopeOf(session), key: textOf('t1') });
        return Array.isArray(found) ? found : [];
    };
    const answers = (): AnsweredByHand => new AnsweredByHand({ ledger: store.ledger, stories: store.stories, now: clock.now });
    const context = { store, clock, proposals: { decidedSince: (caller: AgentCaller, since: Instant): readonly ProposalRecord[] => real.proposals?.decidedSince(caller, since) ?? decided.filter((one) => (one.decidedAt ?? 0) > since) }, setting: (key: string): Switch => settingOf(key) } as unknown as SlotContext;
    const receiver = createReceiver({
        followed: (harness, session) => (current !== null && current.session === session && harness === 'claude' ? { tab: TAB, pane: PANE, lane: current } : null),
        lanesOf: () => (current === null ? [] : [current]),
        observe: () => undefined,
        recaps: { turnEnded: () => undefined },
        engine: { sessionStarted: () => undefined, compacted: () => Promise.resolve(must(parseRestoreText(''))) },
        targets: { targetOf: (tab, lane) => store.scopes.targetOf(tab, lane) },
        turnEnds: createTurnEnds(clock),
        preCompacts: createPreCompacts(),
        claimIdle: () => 'declined',
        restoreMode: () => (restoring === 'off' ? 'off' : 'on'),
        rebindMode: () => 'off',
        rebind: { rebind: async (): Promise<void> => undefined },
        feed: promptFeedOf(context),
        feedMode: () => feedModeOf(feed, tools),
        clock,
        log: () => undefined,
    });
    const dir = mkdtempSync(join(tmpdir(), 'feed-world-'));
    const socketPath = must(parseFsPath(join(dir, 'hooks.sock')));
    const endpoint: HookEndpoint | null = await startHookEndpoint({ socketPath, receiver, log: () => undefined });
    if (endpoint === null) {
        throw new Error('the hook endpoint did not start');
    }
    const post = async (body: Readonly<Record<string, unknown>>): Promise<Reply> => {
        const sent = await postHook(socketPath, 'claude', { cwd: '/work/repo', ...body });
        return { status: sent.status, context: contextOf(sent.body) };
    };
    return {
        store,
        now: () => at,
        advance: (ms) => { at += ms; },
        mode: (value, other = 'unset') => { feed = value; tools = other; },
        restoreMode: (value) => { restoring = value; },
        cursorOf: (session) => store.feedCursors.read(must(parseSessionId(session))),
        herdrReports: (session) => {
            current = laneOf(session);
            store.scopes.attach(TAB, [current]);
        },
        sessionStart: (session, source) => post({ session_id: session, hook_event_name: 'SessionStart', source }),
        prompt: (session) => post({ session_id: session, hook_event_name: 'UserPromptSubmit', prompt: 'continue' }),
        writerRun: (session, ops) => {
            recordOps(store, { scope: scopeOf(session), at: instant(at), cause: 'requested', backend: textOf('fake'), language: textOf('en'), costUsd: usdOf(0), error: null, sessions: [cursor(session)], tasks: oneTask('', null, [session]), ops: [{ task: textOf('t1'), ops }] });
        },
        factsOf: factsIn,
        operatorAnswers: (session, fact) => {
            const done = answers().answer(scopeOf(session), must(parseNonEmptyText(String(fact.id))));
            if (done.kind !== 'answered') {
                throw new Error(`the answer was not taken: ${done.kind}`);
            }
        },
        decide: (seed) => {
            decided.push({ id: textOf(`prop-${seed.short}`), shortId: textOf(`#${seed.short}`), draft: seed.draft, round: countOf(1), verdict: seed.verdict, reason: seed.reason === null ? null : textOf(seed.reason), appliedFact: seed.appliedFact ?? null, createdAt: instant(at - 5_000), decidedAt: instant(at) });
        },
        reviewed: (said): Reviewed => {
            const made = realReview({ store, clock, view: TAB, pane: PANE, laneOf: (session) => current ?? laneOf(session), factsOf: factsIn }, said);
            real.proposals = made.proposals;
            return made.reviewed;
        },
        close: async () => {
            await endpoint.stop();
            store.close();
            rmSync(dir, { recursive: true, force: true });
        },
    };
}
