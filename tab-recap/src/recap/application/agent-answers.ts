import { countOf, textOf, utcMinuteOf, type Count, type Fact, type Section, type Text } from '@stateforge-labs/session-ledger';
import type { CallerFacts } from '#src/ports/agent-tools.ts';
import type { ShortIds } from '#src/recap/domain/short-ids.ts';
import { AGENT_LIMITS } from '#src/wire/agent/contract.ts';

const OPEN_ORDER: readonly Section[] = ['goal', 'now', 'needs', 'decisions', 'next', 'links', 'rules', 'done'];

const HEADINGS: Readonly<Record<Section, string>> = {
    goal: 'Goal',
    now: 'Now',
    needs: 'Needs',
    decisions: 'Decisions',
    next: 'Next',
    links: 'Links',
    rules: 'Rules',
    done: 'Done',
};

const MAX_WORDS = 8;

type Ordering = -1 | 0 | 1;

const bytesOf = (text: Text): Count => countOf(new TextEncoder().encode(text).byteLength);

const flat = (text: Text): Text => textOf(text.replaceAll(/\s+/gu, ' ').trim());

const newestFirst = (a: Fact, b: Fact): Ordering => {
    if (a.lastAt === b.lastAt) {
        return 0;
    }
    return a.lastAt > b.lastAt ? -1 : 1;
};

const reasonOf = (fact: Fact): Text => textOf(fact.why === null ? '' : ` (why: ${flat(fact.why)})`);

const closedOf = (fact: Fact): Text => textOf(`closed${fact.closedWhy === null ? '' : ` ${fact.closedWhy}`}${fact.closedAt === null ? '' : ` ${utcMinuteOf(fact.closedAt)}`}`);

export function fitted(head: readonly Text[], lines: readonly Text[], more: Text): Text {
    const budget = AGENT_LIMITS.answerBytes - bytesOf(textOf(`${head.join('\n')}\n\n${more} 999 more left out.`));
    const kept: Text[] = [];
    let used = countOf(0);
    for (const line of lines) {
        used = countOf(used + bytesOf(line) + 1);
        if (used > budget) {
            break;
        }
        kept.push(line);
    }
    const left = lines.length - kept.length;
    return textOf([...head, ...kept, ...(left === 0 ? [] : ['', `${more} ${left} more left out.`])].join('\n'));
}

export function openAnswer(facts: CallerFacts, ids: ShortIds): Text {
    if (facts.open.length === 0) {
        return textOf('tab-recap has no open notes for this conversation yet.');
    }
    const lines: Text[] = [];
    for (const section of OPEN_ORDER) {
        const here = facts.open.filter((fact) => fact.section === section).toSorted(newestFirst);
        if (here.length > 0) {
            lines.push(textOf(''), textOf(`## ${HEADINGS[section]}`));
            here.forEach((fact) => { lines.push(textOf(`${ids.of(fact.id)} ${flat(fact.text)}${reasonOf(fact)}`)); });
        }
    }
    return fitted([textOf('Open notes of this conversation. Use the short id (like #a1b2c3) to propose closing one.')], lines, textOf('Use recap_search for the rest:'));
}

const wordsOf = (query: Text): readonly Text[] => flat(query).toLowerCase().split(' ').filter((word) => word !== '').slice(0, MAX_WORDS).map((word) => textOf(word));

const haystackOf = (fact: Fact): Text => textOf(`${fact.text} ${fact.why ?? ''} ${fact.closedWhy ?? ''} ${fact.section}`.toLowerCase());

export function searchAnswer(facts: CallerFacts, ids: ShortIds, query: Text): Text {
    const words = wordsOf(query);
    if (words.length === 0) {
        return textOf('Give one or more words to look for.');
    }
    const matching = (list: readonly Fact[]): readonly Fact[] => list.filter((fact) => words.every((word) => haystackOf(fact).includes(word))).toSorted(newestFirst);
    const open = matching(facts.open).map((fact) => textOf(`${ids.of(fact.id)} open ${fact.section}: ${flat(fact.text)}${reasonOf(fact)}`));
    const closed = matching(facts.closed).map((fact) => textOf(`${ids.of(fact.id)} ${closedOf(fact)} ${fact.section}: ${flat(fact.text)}${reasonOf(fact)}`));
    const lines = [...open, ...closed];
    return lines.length === 0 ? textOf(`No note of this conversation matches "${words.join(' ')}".`) : fitted([textOf(`Notes that match "${words.join(' ')}", open first:`), textOf('')], lines, textOf('Narrow the words:'));
}
