import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countOf, factIdOf, textOf } from '@stateforge-labs/session-ledger';
import { shortIdsOf, shortProposalsOf } from '#src/recap/domain/short-ids.ts';

const MINIMUM = countOf(6);
const ids = Array.from({ length: 400 }, (_, at) => factIdOf(`fct_01jx${String(at).padStart(4, '0')}`));

test('a short id is a hash, at least six hex digits, unique among the facts and found again from its text', () => {
    const short = shortIdsOf(ids, MINIMUM);
    const named = ids.map((id) => short.of(id));
    assert.equal(new Set(named).size, ids.length);
    for (const [at, id] of ids.entries()) {
        assert.match(named[at] ?? '', /^#[0-9a-f]{6,16}$/u);
        assert.equal(short.find(named[at] ?? textOf('')), id);
        assert.equal(short.find(textOf((named[at] ?? '').slice(1).toUpperCase())), id, 'the # and the case do not matter');
    }
});

test('ids minted next to each other do not start alike', () => {
    const short = shortIdsOf(ids, MINIMUM);
    const starts = new Set(ids.map((id) => short.of(id).slice(0, 4)));
    assert.ok(starts.size > 100, `${starts.size} different four-digit starts in 400 ids`);
});

test('a text that is too short, not hex, or no fact finds nothing', () => {
    const short = shortIdsOf(ids, MINIMUM);
    const first = short.of(ids[0] ?? factIdOf('x'));
    assert.equal(short.find(textOf(first.slice(0, 4))), null, 'shorter than the minimum');
    assert.equal(short.find(textOf('#zzzzzz')), null);
    assert.equal(short.find(textOf('#000000')), null);
    assert.equal(short.find(textOf('')), null);
});

test('a prefix that two facts share finds none of them', () => {
    const short = shortIdsOf(ids, countOf(1));
    const digits = '0123456789abcdef'.split('');
    const shared = digits.find((digit) => ids.filter((id) => short.of(id).startsWith(`#${digit}`)).length > 1);
    assert.ok(shared !== undefined);
    assert.equal(short.find(textOf(shared)), null);
});

test('a proposal short id is # and p, then at least six hex digits, unique among the proposals and found again from its text', () => {
    const proposals = Array.from({ length: 200 }, (_, at) => textOf(`prp_${String(at).padStart(4, '0')}`));
    const short = shortProposalsOf(proposals, MINIMUM);
    const named = proposals.map((id) => short.of(id));
    assert.equal(new Set(named).size, proposals.length);
    for (const [at, id] of proposals.entries()) {
        assert.match(named[at] ?? '', /^#p[0-9a-f]{6,16}$/u);
        assert.equal(short.find(named[at] ?? textOf('')), id);
    }
    assert.equal(short.find(textOf((named[0] ?? '').replace('#p', '#'))), null, 'a fact short id is not a proposal');
    assert.equal(short.find(textOf('#pffffff')), null);
});
