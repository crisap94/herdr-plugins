import { MESSAGE_LIMIT } from '@stateforge-labs/recap-view';
import { must, parseMilliseconds, parseNonEmptyText, type Unknown } from '@stateforge-labs/session-ledger';
import { scopedStore } from '#src/adapters/db/scoped-reads.ts';
import type { NeedView, ReplyAskIn } from '#src/ports/daemon-commands.ts';
import { AnsweredByHand } from '#src/recap/application/need-answer.ts';
import { PaneTypingLease, type Acquired } from '#src/recap/application/typing-lease.ts';
import { withTypingLease, type Lease } from '#src/recap/application/typing-scope.ts';
import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import type { SessionKey } from '#src/recap/domain/ids.ts';
import type { Wired } from '../wired.ts';
import type { CommandDeps, CommandMaker } from './deps.ts';
import { republishTab } from './answer-need.ts';
import { scopeKnown } from './read-compaction.ts';

type Refusal = 'unknown-tab' | 'unknown-need' | 'not-a-need' | 'not-open' | 'unknown-pane' | 'reply-too-long' | 'empty-reply' | 'typing-busy' | 'blocked' | 'unsupported';
type Reply = { readonly kind: 'ok'; readonly value: NeedView } | { readonly kind: 'refused'; readonly reason: Refusal; readonly detail: null } | Unknown;

const OWNER = must(parseNonEmptyText('tab-recap-reply'));
const NO_WAIT = must(parseMilliseconds(0));
const refuse = (reason: Refusal): Reply => ({ kind: 'refused', reason, detail: null });

function leaseOf(deps: CommandDeps, wired: Wired, pane: SessionKey): Lease {
    const lease = new PaneTypingLease({ owner: OWNER, tokens: wired.fleet, panes: wired.fleet, now: deps.now, pause: (span): Promise<void> => deps.daemon.deps.timers.sleep(span), log: deps.daemon.log });
    return { acquire: (): Promise<Acquired> => lease.acquire(pane, NO_WAIT), release: (): Promise<void> => lease.release(pane) };
}

function checkOf(deps: CommandDeps, wired: Wired, ask: ReplyAskIn): Refusal | null {
    if (scopeKnown(wired, ask.tab) === NO) { return 'unknown-tab'; }
    if (wired.store.tabHosts.ownerOf(ask.tab) !== 'desktop') { return 'unsupported'; }
    if (wired.store.views.readTab(ask.tab)?.lanes.some((lane) => lane.pane === ask.pane) !== true) { return 'unknown-pane'; }
    if (ask.text.trim() === '') { return 'empty-reply'; }
    if (Array.from(ask.text).length > MESSAGE_LIMIT) { return 'reply-too-long'; }
    const scoped = scopedStore(wired.store);
    return new AnsweredByHand({ ledger: scoped.ledger, stories: scoped.stories, now: deps.now }).check(ask.tab, ask.need);
}

export const makeReplyToNeed: CommandMaker<'replyToNeed'> = (deps) => {
    const busy = new Set<SessionKey>();
    return async (ask): Promise<Reply> => {
        const wired = deps.wired();
        const refusal = checkOf(deps, wired, ask);
        if (refusal !== null) { return refuse(refusal); }
        if (busy.has(ask.pane)) { return refuse('typing-busy'); }
        busy.add(ask.pane);
        const leased = await withTypingLease(leaseOf(deps, wired, ask.pane), () => wired.fleet.agents().prompt(ask.pane, ask.text, undefined, { stall: 'refuses-stall' })).finally(() => { busy.delete(ask.pane); });
        if (leased.kind === 'busy') { return refuse('typing-busy'); }
        if (leased.value.kind === 'blocked') { return refuse('blocked'); }
        if (leased.value.kind === 'unknown') { return leased.value; }
        const scoped = scopedStore(wired.store);
        const answered = new AnsweredByHand({ ledger: scoped.ledger, stories: scoped.stories, now: deps.now }).answer(ask.tab, ask.need);
        if (answered.kind === 'answered') {
            republishTab(wired, ask.tab);
            return { kind: 'ok', value: { id: ask.need, tab: ask.tab, isOpen: NO } };
        }
        return answered.kind === 'unknown' ? answered : refuse(answered.reason);
    };
};
