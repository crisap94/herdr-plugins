import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guidanceOf, MESSAGE_LIMIT, NOTE_LIMIT, parseBranchName, parseProse, parseWebBase, restoreFrom, restoreOf } from '@stateforge-labs/recap-view';
import type { CompactionMaterial, Prose, Web } from '@stateforge-labs/recap-view';
import { NO_SECTIONS } from '@stateforge-labs/session-ledger';
import { textOf, type Text } from '@stateforge-labs/session-ledger';

const web: Web = { base: parseWebBase('https://git.example/team/app'), forge: 'gitlab', branch: parseBranchName('feat/cart') };
const sections = {
    ...NO_SECTIONS, goal: textOf('Ship the cart rewrite'), now: [textOf('Running the checkout tests')], needs: [textOf('Should guests keep their basket?')],
    decisions: [textOf('Use sqlite, it needs no server')], next: [textOf('Open the merge request')], rules: [textOf('Never push to main')], links: [textOf('!252'), textOf('`src/cart.ts`')],
};
const said = (raw: string): Prose => parseProse(raw);
const material = (over: Partial<CompactionMaterial> = {}): CompactionMaterial => ({ sections, web, note: null, ...over });

const many = (label: string): Text[] => Array.from({ length: 14 }, (_, at) => textOf(`${label} ${at} ${'x'.repeat(60)}`));

test('over the limit: references go first, then next steps, then decisions; the note and the goal stay whole', () => {
    const big = { ...sections, links: many('ref'), next: many('next'), now: [], decisions: many('decision'), needs: [], rules: [] };
    const text = guidanceOf(material({ sections: big, note: said('keep the note whole') }));
    assert.ok(text.length <= MESSAGE_LIMIT, String(text.length));
    assert.ok(text.includes('keep the note whole') && text.includes('Ship the cart rewrite'));
    assert.ok(!text.includes('ref 13') && text.includes('next 13'), 'references are cut first, from the end');
    assert.ok(text.includes('decision 13'), 'decisions are whole while references can still give');
    const tighter = guidanceOf(material({ sections: { ...big, decisions: many('decision').map((line) => textOf(line + 'y'.repeat(150))) }, note: said('n') }));
    assert.ok(tighter.length <= MESSAGE_LIMIT && !tighter.includes('next 0'), 'next steps go before decisions');
});

test('the note is limited to NOTE_LIMIT and the message to MESSAGE_LIMIT', () => {
    assert.equal(NOTE_LIMIT, 280);
    assert.equal(MESSAGE_LIMIT, 3000);
});

test('a link reference resolves against the web of the session', () => {
    const text = guidanceOf(material({ sections: { ...sections, links: [textOf('#12')] } }));
    assert.ok(text.includes('#12 (') && text.includes('git.example/team/app'), text);
    assert.ok(!guidanceOf(material({ sections: { ...sections, links: [textOf('#12')] }, web: null })).includes('http'));
});

test('restoreOf leads with where things stand, lists the priorities by line and ends by asking for "ok"', () => {
    const text = restoreOf(material({ note: said('the note') }));
    const lines = text.split('\n');
    assert.equal(lines[0], 'We just compacted this conversation. This is where things stand:');
    assert.equal(lines[1], '- Above all, keep: the note');
    assert.equal(lines[2], '- What I want: Ship the cart rewrite');
    assert.ok(lines.at(-1)?.startsWith('Keep these in mind from here on.'));
    assert.deepEqual(restoreOf(material({ sections: NO_SECTIONS, note: null })).split('\n'), [lines[0], lines.at(-1)]);
});

test('over the limit restoreOf cuts references first and stays within MESSAGE_LIMIT', () => {
    const big = { ...sections, links: many('ref'), next: many('next'), now: [], decisions: many('decision'), needs: [], rules: [] };
    const text = restoreOf(material({ sections: big }));
    assert.ok(text.length <= MESSAGE_LIMIT && !text.includes('ref 13') && text.includes('decision 13'));
});

test('restoreFrom wraps a brief in the restore message', () => {
    assert.equal(restoreFrom(said('The brief.')), 'We just compacted this conversation. This is where things stand: The brief. Nothing needs doing yet: just answer "ok".');
});
