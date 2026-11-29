import type { RecapSections } from '@stateforge-labs/session-ledger';
import { linkify } from './links.ts';
import type { Web } from './model.ts';
import { parseProse, type Prose } from './values.ts';

export const MESSAGE_LIMIT = 3000;

export const NOTE_LIMIT = 280;

export interface CompactionMaterial {
    readonly sections: RecapSections;
    readonly web: Web | null;
    readonly note: Prose | null;
}

interface Priorities {
    readonly goal: Prose;
    readonly decisions: readonly Prose[];
    readonly waiting: readonly Prose[];
    readonly unfinished: readonly Prose[];
    readonly rules: readonly Prose[];
    readonly references: readonly Prose[];
}

type Label = 'Decisions we made, and why' | 'Questions waiting for my answer' | 'Unfinished work and next steps' | 'Standing rules I gave you' | 'Exact references to keep as written';

const KEEP = parseProse('When you summarize this conversation, keep these, most important first:');
const DROP = parseProse('Drop raw command output, the details of steps that are finished, and dead ends we already resolved.');
const CARRY_ON = parseProse('Keep these in mind from here on. Nothing needs doing yet: do not start anything or run any command, just answer "ok".');
const RESTORE_LEAD = parseProse('We just compacted this conversation. This is where things stand:');

function resolved(line: Prose, web: Web | null): Prose {
    const joined = linkify(line, [web]).map((part) => (part.url === undefined || part.url === part.text ? part.text : `${part.text} (${part.url})`)).join('');
    return parseProse(joined);
}

const prioritiesOf = ({ sections, web }: CompactionMaterial): Priorities => ({
    goal: parseProse(sections.goal),
    decisions: sections.decisions.map((line) => parseProse(line)),
    waiting: sections.needs.map((line) => parseProse(line)),
    unfinished: [...sections.now, ...sections.next].map((line) => parseProse(line)),
    rules: sections.rules.map((line) => parseProse(line)),
    references: sections.links.map((line) => parseProse(line)).map((line) => resolved(line, web)),
});

const noteOf = (material: CompactionMaterial): Prose => parseProse((material.note ?? '').replace(/\s+/g, ' ').trim());

const stopped = (text: Prose): Prose => (/[.?!]$/u.test(text) ? text : parseProse(`${text}.`));

function list(label: Label, items: readonly Prose[]): readonly Prose[] {
    if (items.length === 0) {
        return [];
    }
    const body = stopped(parseProse(items.join('; ')));
    return [parseProse(`- ${label}: ${body}`)];
}

function linesOf(note: Prose, p: Priorities, lead: Prose): readonly Prose[] {
    const priorities = [
        ...(note === '' ? [] : [`- Above all, keep: ${note}`].map((line) => parseProse(line))),
        ...(p.goal === '' ? [] : [`- What I want: ${p.goal}`].map((line) => parseProse(line))),
        ...list('Decisions we made, and why', p.decisions),
        ...list('Questions waiting for my answer', p.waiting),
        ...list('Unfinished work and next steps', p.unfinished),
        ...list('Standing rules I gave you', p.rules),
        ...list('Exact references to keep as written', p.references),
    ];
    return priorities.length === 0 ? [lead] : [lead, ...priorities];
}

const CUTS: readonly ('references' | 'unfinished' | 'decisions')[] = ['references', 'unfinished', 'decisions'];

function fitted(build: (p: Priorities) => Prose, p: Priorities): Prose {
    const key = CUTS.find((cut) => p[cut].length > 0);
    return build(p).length <= MESSAGE_LIMIT || key === undefined ? build(p) : fitted(build, { ...p, [key]: p[key].slice(0, -1) });
}

function numbered(bullets: readonly Prose[]): readonly Prose[] {
    return bullets.map((bullet, at) => parseProse(`(${at + 1}) ${bullet.replace(/^- /u, '')}`));
}

export function guidanceOf(material: CompactionMaterial): Prose {
    const note = noteOf(material);
    return fitted((p) => {
        const [lead = KEEP, ...bullets] = linesOf(note, p, KEEP);
        return parseProse([lead, ...numbered(bullets), DROP].join(' ').replace(/\s+/gu, ' '));
    }, prioritiesOf(material));
}

export function restoreOf(material: CompactionMaterial): Prose {
    const note = noteOf(material);
    return fitted((p) => parseProse([...linesOf(note, p, RESTORE_LEAD), CARRY_ON].join('\n')), prioritiesOf(material));
}

export function restoreFrom(brief: Prose): Prose {
    return parseProse(`We just compacted this conversation. This is where things stand: ${brief} Nothing needs doing yet: just answer "ok".`);
}
