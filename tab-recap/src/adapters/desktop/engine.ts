import type { GuardedLedger, GuardedRecapRecords } from '#src/ports/guarded-reads.ts';
import type { AgentPanes } from '#src/ports/agents.ts';
import type { RequestPort } from '#src/ports/requests.ts';
import type { DaemonCommands } from '#src/ports/daemon-commands.ts';
import { withTypingLease, type Lease } from '#src/recap/application/typing-scope.ts';
import { MESSAGE_LIMIT } from '@stateforge-labs/recap-view';
import type { HandoffPrintService } from '#src/ports/handoff-print.ts';
import type { LegacyStories as Stories } from '@stateforge-labs/session-ledger';
import type { TabViewStore } from '#src/ports/tab-views.ts';
import { compactPreviewOf, type CompactPreview } from '#src/recap/application/compact-preview.ts';
import { handoffMessageOf, type HandoffRead } from '#src/recap/application/handoff-message.ts';
import { AnsweredByHand, type NeedAnswer, type NeedRefusal } from '#src/recap/application/need-answer.ts';
import type { SessionKey, ScopeId } from '#src/recap/domain/ids.ts';
import type { NonEmptyText, Text, Unknown } from '@stateforge-labs/session-ledger';
import type { Instant } from '@stateforge-labs/session-ledger';
import { YES } from '#src/recap/domain/gui-tab-parts.ts';

export interface EngineParts {
    readonly ledger: Pick<GuardedLedger, 'keysOf' | 'allOf'>;
    readonly stories: Pick<Stories, 'keep'>;
    readonly records: Pick<GuardedRecapRecords, 'readRecap'>;
    readonly views: Pick<TabViewStore, 'readTab' | 'tabOf'>;
    readonly printer: HandoffPrintService;
    readonly now: () => Instant;
    readonly republish: (tab: ScopeId) => void;
    readonly requests: Pick<RequestPort, 'requestCompact'>;
    readonly commands?: () => Pick<DaemonCommands, 'compact'> | null;
    readonly agents: Pick<AgentPanes, 'prompt'>;
    readonly typing: (pane: SessionKey) => Lease;
}

export type CompactStart = { readonly kind: 'queued' } | { readonly kind: 'refused'; readonly reason: 'note-too-long' | 'unknown-pane' };

export type ReplyRefusal = NeedRefusal | 'unknown-pane' | 'reply-too-long' | 'empty-reply' | 'typing-busy' | 'blocked';

export type ReplySent = { readonly kind: 'replied'; readonly id: NonEmptyText } | { readonly kind: 'refused'; readonly reason: ReplyRefusal } | Unknown;

export class DesktopEngine {
    private readonly parts: EngineParts;
    private readonly answers: AnsweredByHand;
    private readonly typing = new Set<SessionKey>();

    constructor(parts: EngineParts) {
        this.parts = parts;
        this.answers = new AnsweredByHand({ ledger: parts.ledger, stories: parts.stories, now: parts.now });
    }

    answer(tab: ScopeId, id: NonEmptyText): NeedAnswer {
        const answered = this.answers.answer(tab, id);
        if (answered.kind === 'answered') { this.parts.republish(tab); }
        return answered;
    }

    compactMessage(tab: ScopeId, pane: SessionKey, note: Text): CompactPreview {
        return compactPreviewOf(this.parts, tab, pane, note);
    }

    compact(tab: ScopeId, pane: SessionKey, note: Text): CompactStart {
        const preview = compactPreviewOf(this.parts, tab, pane, note);
        if (preview.kind === 'refused') { return preview; }
        const commands = this.parts.commands?.() ?? null;
        if (commands === null) {
            this.parts.requests.requestCompact({ tab, pane, note: note === '' ? null : note, origin: 'operator' });
        } else {
            void commands.compact({ tab, pane, note, origin: 'operator', keepsUnsupported: YES });
        }
        return { kind: 'queued' };
    }

    private refusalOf(tab: ScopeId, pane: SessionKey, id: NonEmptyText, text: Text): ReplyRefusal | null {
        if (this.parts.views.readTab(tab)?.lanes.some((each) => each.pane === pane) !== true) { return 'unknown-pane'; }
        if (text.trim() === '') { return 'empty-reply'; }
        if (Array.from(text).length > MESSAGE_LIMIT) { return 'reply-too-long'; }
        return this.answers.check(tab, id);
    }

    async reply(tab: ScopeId, pane: SessionKey, id: NonEmptyText, text: Text): Promise<ReplySent> {
        const refusal = this.refusalOf(tab, pane, id, text);
        if (refusal !== null) { return { kind: 'refused', reason: refusal }; }
        if (this.typing.has(pane)) { return { kind: 'refused', reason: 'typing-busy' }; }
        this.typing.add(pane);
        const leased = await withTypingLease(this.parts.typing(pane), () => this.parts.agents.prompt(pane, text, undefined, { stall: 'refuses-stall' })).finally(() => { this.typing.delete(pane); });
        if (leased.kind === 'busy') { return { kind: 'refused', reason: 'typing-busy' }; }
        if (leased.value.kind === 'blocked') { return { kind: 'refused', reason: 'blocked' }; }
        if (leased.value.kind === 'unknown') { return leased.value; }
        const answered = this.answer(tab, id);
        if (answered.kind === 'answered') { return { kind: 'replied', id }; }
        return answered.kind === 'unknown' ? answered : { kind: 'refused', reason: answered.reason };
    }

    handoffMessage(tab: ScopeId, from: SessionKey, to: SessionKey | null): Promise<HandoffRead> {
        return handoffMessageOf(this.parts, tab, from, to);
    }
}
