import { countOf, parseText, textOf, type Count, type Text } from '@stateforge-labs/session-ledger';
import type { ProposalCloseWhy, ProposalDraft, ProposalRecord, ProposalRefusal, ProposalSection } from '#src/ports/agent-tools.ts';
import { AGENT_LIMITS } from '#src/wire/agent/contract.ts';
import { fitted } from './agent-answers.ts';
import type { ToolArgs } from './agent-request.ts';

export interface Draft {
    readonly kind: 'draft';
    readonly draft: ProposalDraft;
}

export interface Invalid {
    readonly kind: 'invalid';
    readonly text: Text;
}

export type Drafted = Draft | Invalid;

type ArgName = 'fact' | 'why' | 'argument' | 'reply_to' | 'section' | 'text';

const CLOSE_WHYS: readonly ProposalCloseWhy[] = ['done', 'answered', 'wrong', 'superseded'];

const SECTIONS: readonly ProposalSection[] = ['needs', 'decisions', 'next', 'now', 'links', 'done'];

const REFUSALS: Readonly<Record<ProposalRefusal, string>> = {
    'no-session': 'tab-recap cannot check which conversation you are in, so it takes no proposal from you.',
    'unknown-fact': 'No open note of this conversation has that id. Read the ids again with recap_open or recap_search.',
    'fact-closed': 'That note is closed already.',
    'task-ambiguous': 'The notes of this conversation belong to more than one piece of work, so tab-recap cannot tell where this one goes. Close an existing note instead.',
    'no-task': 'tab-recap has no piece of work for this conversation yet. Try again after its next recap.',
    'too-many-pending': `You have ${AGENT_LIMITS.pendingPerSession} proposals waiting for an answer. Wait for them: recap_proposals lists them.`,
    'too-many-reviews': `You have had ${AGENT_LIMITS.reviewsPerHour} proposals reviewed in the last hour. Wait before you propose again.`,
    rounds: `This proposal had its ${AGENT_LIMITS.roundsPerProposal} rounds. Start a new proposal only if you have something new to say.`,
    'unknown-reply': 'reply_to does not name a proposal of yours. Read the ids with recap_proposals.',
    'decision-needs-why': 'A decision needs its reason in why.',
    'review-off': 'The proposal review is off on this machine, so tab-recap takes no proposal from you. This is final: do not propose again in this conversation.',
    'no-recap-yet': 'tab-recap has not written the first recap of this conversation yet. Try again after its next recap.',
};

export const refusalText = (reason: ProposalRefusal): Text => textOf(REFUSALS[reason]);

const textArg = (args: ToolArgs, name: ArgName): Text | null => {
    const raw = args[name];
    const parsed = typeof raw === 'string' && raw.trim() !== '' ? parseText(raw.trim()) : null;
    return parsed?.kind === 'ok' ? parsed.value : null;
};

const overLimit = (values: readonly (Text | null)[]): Count => countOf(values.filter((value) => value !== null && value.length > AGENT_LIMITS.argumentChars).length);

const invalid = (text: Text): Drafted => ({ kind: 'invalid', text });

export function closeDraftOf(args: ToolArgs): Drafted {
    const fact = textArg(args, 'fact');
    const why = CLOSE_WHYS.find((each) => each === args['why']);
    const argument = textArg(args, 'argument');
    const replyTo = textArg(args, 'reply_to');
    if (fact === null || why === undefined || argument === null) {
        return invalid(textOf(`recap_propose_close needs fact (a short id), why (${CLOSE_WHYS.join(', ')}) and argument.`));
    }
    return overLimit([argument]) > 0 ? invalid(textOf(`argument is longer than ${AGENT_LIMITS.argumentChars} characters.`)) : { kind: 'draft', draft: { kind: 'close', fact, why, argument, replyTo } };
}

export function addDraftOf(args: ToolArgs): Drafted {
    const section = SECTIONS.find((each) => each === args['section']);
    const text = textArg(args, 'text');
    const why = textArg(args, 'why');
    const argument = textArg(args, 'argument');
    const replyTo = textArg(args, 'reply_to');
    if (section === undefined || text === null || argument === null) {
        return invalid(textOf(`recap_propose_add needs section (${SECTIONS.join(', ')}), text and argument.`));
    }
    return overLimit([argument, text, why]) > 0 ? invalid(textOf(`text, why and argument are each at most ${AGENT_LIMITS.argumentChars} characters.`)) : { kind: 'draft', draft: { kind: 'add', section, text, why, argument, replyTo } };
}

const subjectOf = (record: ProposalRecord): Text => textOf(record.draft.kind === 'close' ? `close ${record.draft.fact} (${record.draft.why})` : `add to ${record.draft.section}: ${record.draft.text}`);

const stateOf = (record: ProposalRecord): Text => textOf(`${record.verdict}${record.reason === null ? '' : `: ${record.reason}`}`);

export const proposalLine = (record: ProposalRecord): Text => textOf(`${record.shortId} round ${record.round} ${subjectOf(record)} -> ${stateOf(record)}`);

export const proposalsText = (records: readonly ProposalRecord[]): Text =>
    records.length === 0 ? textOf('You have made no proposal in this conversation.') : fitted([textOf('Your proposals, newest first:')], records.toReversed().map(proposalLine), textOf('Older ones:'));

const ANSWER_HINT: Readonly<Record<'rejected' | 'asked', string>> = {
    rejected: 'You may answer with a new proposal that sets reply_to to this id and brings what was missing.',
    asked: 'Answer the question with a new proposal that sets reply_to to this id.',
};

const sentenceOf = (line: Text): Text => (/[.!?]$/u.test(line) ? line : textOf(`${line}.`));

export function decidedText(record: ProposalRecord): Text {
    const line = sentenceOf(textOf(`Proposal ${record.shortId} ${stateOf(record)}`));
    if (record.verdict === 'accepted') {
        return textOf(`${line} tab-recap applied it.`);
    }
    return textOf(record.verdict === 'rejected' || record.verdict === 'asked' ? `${line} ${ANSWER_HINT[record.verdict]}` : line);
}

export const pendingText = (record: ProposalRecord): Text =>
    textOf(`Proposal ${record.shortId} is still being reviewed after ${AGENT_LIMITS.verdictWaitMs / 1000} seconds. Read its answer later with recap_proposals.`);
