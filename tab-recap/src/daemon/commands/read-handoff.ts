import { duration, must, parseNonEmptyText, textOf, type Duration, type Instant, type Text } from '@stateforge-labs/session-ledger';
import { wireIdOf } from '#src/adapters/db/handoff-ids.ts';
import { HOLD_CAP_SECONDS } from '#src/wire/api/index.ts';
import { LOCAL_REQUESTER } from '#src/ports/ask-ledger.ts';
import type { HandoffAnswerRecord } from '#src/ports/handoff-answers.ts';
import type { DaemonApiPort, HandoffView } from '#src/ports/daemon-commands.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { HANDOFF_EXCHANGE } from '#src/recap/domain/handoff.ts';
import { messageKeyOf, parseHandoffOutcome, parseStoredHandoffOutcome } from '#src/recap/domain/handoff-outcome.ts';
import type { HandoffId } from '#src/recap/domain/ids.ts';
import type { HandoffState } from '#src/wire/api/index.ts';
import type { CommandDeps, CommandMaker } from './deps.ts';
import { askIdOf, workOf, type Work, type WorkNote } from './read-compaction.ts';

interface Reading {
    readonly state: HandoffState;
    readonly answer: HandoffAnswerRecord | null;
    readonly at: Instant;
}

const isFinal = (state: HandoffState): Flag => (state === 'answered' || state === 'interrupted' ? YES : NO);

function textOfAnswer(deps: CommandDeps, answer: HandoffAnswerRecord): Text | null {
    const outcome = parseHandoffOutcome(answer.kind, answer.reason);
    const key = outcome.kind === 'ok' ? messageKeyOf(outcome.value) : null;
    return key === null ? null : deps.daemon.deps.config.messagesOf().cli.handoff[key];
}

function answerOfNote(id: HandoffId, note: WorkNote): HandoffAnswerRecord | null {
    const { result } = note;
    const stored = result === null ? null : parseStoredHandoffOutcome(result.kind, result.reason);
    return result === null || stored === null || stored.kind !== 'ok' ? null : { kind: stored.value.kind, reason: result.reason, id, at: result.at };
}

function readingOf(deps: CommandDeps, id: HandoffId, wire: Text, work: Work): Reading {
    const wired = deps.wired();
    const answer = wired.store.handoffs.handoffAnswer(id) ?? answerOfNote(id, work.note);
    if (answer !== null) { return { state: answer.kind === 'failed' && answer.reason === 'interrupted' ? 'interrupted' : 'answered', answer, at: answer.at }; }
    const { note, outcome } = work;
    if (outcome?.kind === 'interrupted' || note.at < deps.daemon.deps.startedAt) { return { state: 'interrupted', answer: null, at: note.at }; }
    const key = askIdOf(wire);
    const taken = key !== null && wired.store.asks.lookup(HANDOFF_EXCHANGE, LOCAL_REQUESTER, key) !== null;
    return { state: taken ? 'taken' : 'queued', answer: null, at: note.at };
}

interface Shown {
    readonly outcome: Text | null;
    readonly reason: Text | null;
    readonly text: Text | null;
}

function shownOf(deps: CommandDeps, reading: Reading): Shown {
    const { answer } = reading;
    if (answer === null) {
        if (reading.state !== 'interrupted') { return { outcome: null, reason: null, text: null }; }
        return { outcome: textOf('failed'), reason: textOf('interrupted'), text: deps.daemon.deps.config.messagesOf().cli.handoff['failed.interrupted'] };
    }
    return { outcome: textOf(answer.kind), reason: answer.reason, text: textOfAnswer(deps, answer) };
}

export function handoffViewOf(deps: CommandDeps, id: HandoffId): HandoffView | null {
    const wire = wireIdOf(id);
    const work = wire === null ? null : workOf(deps.wired().store.asks, wire, 'handoff');
    if (wire === null || work === null || work.note.to === null) { return null; }
    const reading = readingOf(deps, id, wire, work);
    const { outcome, reason, text } = shownOf(deps, reading);
    return { id, tab: work.note.tab, from: work.note.pane, to: work.note.to, state: reading.state, outcome, reason, createdAt: work.note.at, updatedAt: reading.at, text };
}

const cappedOf = (wait: Duration): Duration => duration(Math.min(wait, HOLD_CAP_SECONDS * 1000));

type Read = ReturnType<DaemonApiPort['handoffById']>;

export const makeHandoffById: CommandMaker<'handoffById'> = (deps) => async (id, wait, gone): Read => {
    const first = handoffViewOf(deps, id);
    if (first === null) { return { kind: 'refused', reason: 'unknown-handoff', detail: null }; }
    if (wait === null || isFinal(first.state) === YES || gone.aborted) { return { kind: 'ok', value: first }; }
    const key = must(parseNonEmptyText(wireIdOf(id) ?? ''));
    await deps.bus.waitFor('handoff', key, cappedOf(wait), gone);
    const view = handoffViewOf(deps, id) ?? first;
    return { kind: 'ok', value: view };
};
