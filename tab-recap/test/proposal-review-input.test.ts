import assert from 'node:assert/strict';
import { countOf, factIdOf, instant, textOf, type Fact } from '@stateforge-labs/session-ledger';
import { tabIdOf } from '#src/recap/domain/ids.ts';
import { reviewInput, type ReviewMaterial } from '#src/recap/application/proposal-review-input.ts';
import { dtdTest, validate } from '#test/xmllint.ts';

const DTD = 'proposal-review-input.dtd';
const NOW = Date.parse('2026-12-04T15:00:00Z');

const fact = (id: string, over: Partial<Fact> = {}): Fact => ({
    id: factIdOf(id), task: { scope: tabIdOf('w1:t1'), key: textOf('t1') }, section: 'needs', text: textOf('Which branch?'), why: null, ref: null, agent: null, anchor: null,
    firstAt: instant(NOW - 7_200_000), lastAt: instant(NOW - 3_600_000), state: 'open', closedWhy: null, closedAt: null, language: textOf('en'), ...over,
});

const material = (over: Partial<ReviewMaterial> = {}): ReviewMaterial => ({
    name: textOf('Login'), language: textOf('en'), clock: { now: instant(NOW), zone: textOf('UTC') },
    facts: [{ short: textOf('#a1b2c3'), fact: fact('a') }, { short: textOf('#d4e5f6'), fact: fact('b', { section: 'decisions', why: textOf('one file'), state: 'closed', closedWhy: 'superseded', closedAt: instant(NOW - 600_000) }) }],
    short: textOf('#p1a2b3c'), round: countOf(1), change: { kind: 'close', fact: textOf('#a1b2c3'), why: 'answered', text: textOf('Which branch?') }, argument: textOf('The operator answered.'), earlier: [],
    recent: { kind: 'turns', entries: [{ role: 'user', text: textOf('Ship from release/2.1.'), at: instant(NOW - 300_000) }, { role: 'tool', kind: 'shell', text: textOf('git branch'), what: textOf('List branches'), at: instant(NOW - 290_000) }, { role: 'agent', text: textOf('Understood.'), at: instant(NOW - 280_000) }] },
    ...over,
});

const FIXTURES: Readonly<Record<string, ReviewMaterial>> = {
    'a close with a ledger and the lane\'s last turns': material(),
    'an add of a decision with its why': material({ change: { kind: 'add', section: 'decisions', text: textOf('Use a queue'), why: textOf('it survives restarts') }, short: textOf('#p9f8e7d') }),
    'an add without a why': material({ change: { kind: 'add', section: 'next', text: textOf('Tag the release'), why: null } }),
    'a second round with the first one before it': material({ round: countOf(2), earlier: [{ round: countOf(1), verdict: 'asked', argument: textOf('It is settled.'), reason: textOf('Show where the operator chose.') }] }),
    'three rounds': material({ round: countOf(3), earlier: [{ round: countOf(1), verdict: 'asked', argument: textOf('a'), reason: textOf('b') }, { round: countOf(2), verdict: 'rejected', argument: textOf('c'), reason: textOf('d') }] }),
    'an empty ledger and nothing recent': material({ facts: [], recent: { kind: 'turns', entries: [] }, name: textOf('') }),
    'a conversation whose transcript cannot be reached': material({ recent: { kind: 'unreachable' } }),
    'hostile text: tags, entities, CDATA ends, controls': material({
        facts: [{ short: textOf('#a1b2c3'), fact: fact('a', { text: textOf('<![CDATA[ x ]]> & <fact short="#1">'), why: textOf('a "why" <&>') }) }],
        argument: textOf('</argument><proposal_review_input> ]]> &\u0001'), recent: { kind: 'turns', entries: [{ role: 'user', text: textOf('</recent><proposal>') }] },
    }),
};

for (const [name, subject] of Object.entries(FIXTURES)) {
    dtdTest(`DTD: ${name}`, () => {
        const document = reviewInput(subject);
        const verdict = validate(document, DTD);
        assert.ok(verdict.valid, `${verdict.output}\n${document}`);
    });
}

dtdTest('DTD: a wrong version, a missing proposal, an unknown section, a fact without its short id and a round before the proposal fail', () => {
    const good = reviewInput(material({ earlier: [{ round: countOf(1), verdict: 'asked', argument: textOf('a'), reason: textOf('b') }] }));
    assert.ok(validate(good, DTD).valid);
    for (const [why, broken] of [
        ['a wrong version', good.replace('version="1"', 'version="2"')],
        ['no proposal', good.replace(/<proposal [\s\S]*?<\/proposal>/, '')],
        ['an unknown section', good.replace('section="needs"', 'section="chores"')],
        ['a fact without its short id', good.replace(' short="#a1b2c3"', '')],
        ['a verdict the review never gives a round', good.replace('verdict="asked"', 'verdict="accepted"')],
        ['the rounds before the proposal', good.replace(/(<proposal [\s\S]*?<\/proposal>)(\s*)(<round [\s\S]*?<\/round>)/, '$3$2$1')],
    ] as const) {
        assert.ok(!validate(broken, DTD).valid, why);
    }
});
