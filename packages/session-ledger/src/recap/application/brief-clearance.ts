import { must } from '#src/protocol/result.ts';
import type { ForbiddenPatterns } from '#src/recap/domain/forbidden-words.ts';
import type { RecapSections } from '#src/recap/domain/shape.ts';
import { parseText, type Text } from '#src/recap/domain/text.ts';

type Clearance = 'clear' | 'refused';

const EMPTY = must(parseText(''));

export function forbiddenIn(text: Text, own: Text, forbidden: ForbiddenPatterns): readonly Text[] {
    const spoken = new Set([...own.matchAll(forbidden.phrases)].map((hit) => hit[0].toLowerCase()));
    const phrases = [...text.matchAll(forbidden.phrases)].map((hit) => hit[0]).filter((phrase) => !spoken.has(phrase.toLowerCase()));
    const used = new Set([...own.matchAll(forbidden.words)].map((hit) => hit[0].toLowerCase().replace(/s$/u, '')));
    const words = [...text.replace(forbidden.phrases, ' ').matchAll(forbidden.words)].map((hit) => hit[0]).filter((word) => !used.has(word.toLowerCase().replace(/s$/u, '')));
    return [...phrases, ...words].map((line) => must(parseText(line)));
}

const clearance = (line: Text, own: Text, forbidden: ForbiddenPatterns): Clearance => (forbiddenIn(line, own, forbidden).length === 0 ? 'clear' : 'refused');

export function cleanSections(sections: RecapSections, mine: Text, forbidden: ForbiddenPatterns): RecapSections {
    const goal = must(parseText(sections.goal));
    const kept = (lines: readonly Text[]): readonly Text[] => lines.map((line) => must(parseText(line))).filter((line) => clearance(line, mine, forbidden) === 'clear');
    return {
        goal: clearance(goal, mine, forbidden) === 'clear' ? goal : EMPTY,
        now: kept(sections.now),
        needs: kept(sections.needs),
        done: kept(sections.done),
        decisions: kept(sections.decisions),
        next: kept(sections.next),
        links: kept(sections.links),
        rules: kept(sections.rules),
    };
}
