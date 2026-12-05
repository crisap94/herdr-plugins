// The agent-tools screenshots: invented notes, answered by the plugin's own pure formatters (`openAnswer`, `decidedText`,
// `proposalsText`, `feedTextOf`), drawn as a transcript. Nothing here reads a real session or calls a model.
import { countOf, instant, textOf, type Fact, type FactId } from '@stateforge-labs/session-ledger';
import type { ProposalRecord } from '#src/ports/agent-tools.ts';
import { openAnswer } from '#src/recap/application/agent-answers.ts';
import { shortIdsOfFacts } from '#src/recap/application/agent-ids.ts';
import { decidedText, proposalsText } from '#src/recap/application/agent-proposal-tools.ts';
import { feedTextOf, type FeedItem } from '#src/recap/domain/feed.ts';
import { tabIdOf } from '#src/recap/domain/ids.ts';

const NOW = 1_760_000_000_000;
const MIN = 60_000;
const ago = (minutes: number): number => NOW - minutes * MIN;
const FEED_BYTES = 1_500;

function fact(id: string, section: Fact['section'], text: string, at: number, more: Partial<Fact> = {}): Fact {
    return { id: id as FactId, task: { scope: tabIdOf('w1:t1'), key: textOf('t1') }, section, text: textOf(text), why: null, ref: null, agent: null, anchor: null, firstAt: instant(at), lastAt: instant(at), state: 'open', closedWhy: null, closedAt: null, language: textOf('en'), ...more };
}

const OPEN: readonly Fact[] = [
    fact('f1', 'goal', 'Move checkout to the v2 payments API, no downtime.', ago(300)),
    fact('f2', 'now', 'Wiring the v2 client behind a feature flag', ago(12)),
    fact('f3', 'needs', 'Should v1 keep accepting gift cards after the cut-over?', ago(95)),
    fact('f7', 'decisions', 'Keep the old endpoint until Friday', ago(280), { why: textOf('the mobile app still calls it') }),
    fact('f9', 'next', 'Canary at 5% of traffic', ago(30)),
    fact('f11', 'rules', 'Never push to main', ago(300)),
    fact('f4', 'done', '!938 merged: every v1 field mapped to v2', ago(40)),
];

const CLOSED: readonly Fact[] = [
    fact('f8', 'decisions', 'Retry three times, not five', ago(200), { why: textOf('the gateway rate-limits after four'), state: 'closed', closedWhy: 'superseded', closedAt: instant(ago(150)) }),
];

const IDS = shortIdsOfFacts([...OPEN, ...CLOSED]);
const idOf = (id: string): string => IDS.of(id as FactId);

const ESC = String.fromCodePoint(0x1b);
const dim = (text: string): string => `${ESC}[90m${text}${ESC}[39m`;
const call = (text: string): string => `${ESC}[36m${ESC}[1m${text}${ESC}[22m${ESC}[39m`;
const WRAP = 74;

/** Words fill each line up to `WRAP` cells; a continuation line is indented by two. */
function wrapped(line: string): readonly string[] {
    const out: string[] = [];
    let current = '';
    for (const word of line.split(' ')) {
        if (current !== '' && current.length + 1 + word.length > WRAP) {
            out.push(current);
            current = `  ${word}`;
        } else {
            current = current === '' ? word : `${current} ${word}`;
        }
    }
    return [...out, current];
}

const flat = (text: string): readonly string[] => text.split('\n').flatMap((line) => (line.includes(ESC) ? [line] : wrapped(line)));

const proposal = (short: string, verdict: ProposalRecord['verdict'], reason: string | null): ProposalRecord => ({
    id: textOf(short), shortId: textOf(short), round: countOf(1), verdict, reason: reason === null ? null : textOf(reason), appliedFact: null,
    createdAt: instant(ago(3)), decidedAt: instant(ago(2)),
    draft: { kind: 'close', fact: textOf(idOf('f3')), why: 'answered', argument: textOf('The user answered in the last turn.'), replyTo: null },
});

const ACCEPTED = proposal('#p7c1d2e', 'accepted', 'the user said gift cards stay on v1');

const FEED: readonly FeedItem[] = [
    { kind: 'verdict', proposal: textOf('#p7c1d2e'), asks: 'close', subject: textOf('Should v1 keep accepting gift cards after the cut-over?'), verdict: 'accepted', reason: textOf('the user said gift cards stay on v1') },
    { kind: 'closed', fact: textOf(idOf('f9')), why: 'done', text: textOf('Canary at 5% of traffic') },
    { kind: 'added', fact: textOf('#2b9e41'), section: 'decisions', text: textOf('Gift cards stay on v1 until the next release') },
];

/** The open notes the agent reads with `recap_open`. */
export function openLines(): readonly string[] {
    return [call('recap_open()'), '', ...flat(openAnswer({ open: OPEN, closed: CLOSED }, IDS))];
}

/** A proposal to close a note, its verdict and the list of proposals. */
export function proposeLines(): readonly string[] {
    return [
        call(`recap_propose_close(fact: "${idOf('f3')}", why: "answered")`),
        dim('  argument: the user answered in the last turn.'),
        '',
        ...flat(decidedText(ACCEPTED)),
        '',
        call('recap_proposals()'),
        '',
        ...flat(proposalsText([ACCEPTED])),
    ];
}

/** What the daemon adds to the agent's next prompt. */
export function feedLines(): readonly string[] {
    return [dim('> keep going with the canary'), '', dim('the daemon adds this to the prompt:'), ...flat(feedTextOf(FEED, countOf(FEED_BYTES)) ?? '')];
}
