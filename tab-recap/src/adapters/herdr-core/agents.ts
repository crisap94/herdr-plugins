import { laneStatus } from '#src/recap/domain/status.ts';
import { SYSTEM_TIMERS } from '#src/ports/timers.ts';
import type { AgentPanes, AgentLookup, LineBehavior, PromptStance, PromptWaitFor, Prompted } from '#src/ports/agents.ts';
import type { CompactionLine } from '#src/recap/domain/compaction-plan.ts';
import type { Duration, Text } from '@stateforge-labs/session-ledger';
import type { Done } from '#src/ports/columns.ts';
import { unknown } from '@stateforge-labs/session-ledger';
import type { Unknown } from '@stateforge-labs/session-ledger';
import { must } from '@stateforge-labs/session-ledger';
import { causeOf } from '@stateforge-labs/session-ledger';
import { uncheckedAgentKind, type SessionKey } from '#src/recap/domain/ids.ts';
import { parseNonEmptyText, parseText, textOf } from '@stateforge-labs/session-ledger';
import { duration as ledgerDuration } from '@stateforge-labs/session-ledger';
import { duration, parseHcParams, unknownOfCore } from './sdk-core.ts';
import type { CoreLink, Duration as CoreDuration, HcParams, HcPayload, HcTerminal, NonEmptyText as CoreText } from './sdk-core.ts';
import { isRemoteLane } from '#src/recap/domain/remote-lane.ts';
import { HC_ENTER, keysOf } from './keys.ts';
import { agentOfApp } from './kinds.ts';
import { HC_KEYS_METHOD, HC_LINE_REFUSED, HC_NO_TYPING, HC_WORD_REFUSED, HC_SEND_METHOD, HC_TYPING_TIMEOUT, HC_WAIT_MARGIN_MS, HC_WAIT_METHOD } from '../desktop/constants.ts';

export interface HcSeen {
    readonly kind: 'seen';
    readonly terminal: HcTerminal | null;
}

export type HcSeenResult = HcSeen | Unknown;

export type HcSeenLookup = (pane: SessionKey) => Promise<HcSeenResult>;

export type HcWire = Pick<CoreLink, 'call'>;

export type Pause = (wait: Duration) => Promise<void>;

interface Answered {
    readonly kind: 'answered';
    readonly value: HcPayload;
}

interface Blocked {
    readonly kind: 'blocked';
}

type WaitEnd = 'ended' | 'checked-in';

const BLOCKED_REASONS: readonly string[] = ['blocked:', 'status_mismatch:'];

const onAnotherMachine = (pane: SessionKey): Unknown => unknown({ why: 'not-found', what: textOf(`the lane ${pane} runs on another machine`) });

const unreadable = (detail: Text): Prompted => unknown({ why: 'unreadable', detail: causeOf(detail) });

function endOf(payload: HcPayload): WaitEnd {
    return new Map(Object.entries(payload)).get('ended') === false ? 'checked-in' : 'ended';
}

export class HcCoreAgents implements AgentPanes {
    private readonly lookup: HcSeenLookup;
    private readonly wire: HcWire;
    private readonly pause: Pause;

    constructor(lookup: HcSeenLookup, wire: HcWire, pause: Pause = (wait): Promise<void> => SYSTEM_TIMERS.sleep(wait)) {
        this.lookup = lookup;
        this.wire = wire;
        this.pause = pause;
    }

    private async call(method: CoreText, params: HcParams, timeout: CoreDuration = HC_TYPING_TIMEOUT): Promise<Answered | Blocked | Unknown> {
        const answer = await this.wire.call(method, params, timeout);
        if (answer.kind === 'answer') {
            return { kind: 'answered', value: answer.value };
        }
        const why = answer.why;
        return why.why === 'failed' && BLOCKED_REASONS.some((reason) => why.detail.startsWith(reason)) ? { kind: 'blocked' } : unknownOfCore(answer);
    }

    async status(pane: SessionKey): Promise<AgentLookup> {
        const found = await this.lookup(pane);
        if (found.kind !== 'seen') {
            return found;
        }
        const terminal = found.terminal;
        if (terminal === null) {
            return unknown({ why: 'not-found', what: textOf(`agent ${pane}`) });
        }
        const app = parseNonEmptyText(terminal.app);
        const normalized = app.kind === 'ok' ? agentOfApp(app.value) : null;
        return { kind: 'agent', agent: normalized ?? uncheckedAgentKind(terminal.app), status: laneStatus(textOf(terminal.status)) };
    }

    private async keyed(pane: SessionKey, keys: readonly Text[]): Promise<Prompted> {
        const done = await this.call(HC_KEYS_METHOD, must(parseHcParams({ terminal: pane, keys })));
        return done.kind === 'answered' ? { kind: 'sent' } : done;
    }

    private async pasted(pane: SessionKey, text: Text, stance: PromptStance | undefined): Promise<Prompted> {
        const fields = stance?.stall === 'refuses-stall' ? { terminal: pane, text, if: 'idle' } : { terminal: pane, text };
        const done = await this.call(HC_SEND_METHOD, must(parseHcParams(fields)));
        return done.kind === 'answered' ? { kind: 'sent' } : done;
    }

    private async waited(pane: SessionKey, wait: PromptWaitFor, stance: PromptStance): Promise<Prompted> {
        const budget = Number(wait.timeout);
        const done = await this.call(HC_WAIT_METHOD, must(parseHcParams({ terminal: pane, timeout: budget / 1000 })), duration(budget + Number(HC_WAIT_MARGIN_MS)));
        if (done.kind !== 'answered') {
            return done;
        }
        return endOf(done.value) === 'ended' || stance.stall === 'accepts-stall' ? { kind: 'sent' } : unknown({ why: 'timeout', after: ledgerDuration(budget) });
    }

    async prompt(pane: SessionKey, text: Text, wait: PromptWaitFor | undefined, stance: PromptStance): Promise<Prompted> {
        if (isRemoteLane(pane) === 'present') {
            return onAnotherMachine(pane);
        }
        const sent = await this.pasted(pane, text, stance);
        return sent.kind !== 'sent' || wait === undefined ? sent : this.waited(pane, wait, stance);
    }

    async typeLine(pane: SessionKey, line: CompactionLine, behavior: LineBehavior): Promise<Prompted> {
        if (isRemoteLane(pane) === 'present') {
            return onAnotherMachine(pane);
        }
        const [word, ...rest] = line.pieces;
        if (word === undefined || line.pieces.some((piece) => /[\r\n]/u.test(piece))) {
            return unreadable(HC_LINE_REFUSED);
        }
        const keys = keysOf(word);
        if (keys === null) {
            return unreadable(HC_WORD_REFUSED);
        }
        const typed = await this.keyed(pane, keys);
        if (typed.kind !== 'sent') {
            return typed;
        }
        if (rest.length > 0) {
            return this.pasted(pane, must(parseText(rest.join(''))), undefined);
        }
        await this.pause(behavior.enterDelay);
        return this.keyed(pane, HC_ENTER);
    }

    askNote(): Promise<Done> {
        return Promise.resolve(unknown({ why: 'unreachable', detail: causeOf(must(parseText(HC_NO_TYPING))) }));
    }
}
