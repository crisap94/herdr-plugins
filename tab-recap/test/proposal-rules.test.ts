import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countOf, factIdOf, textOf } from '@stateforge-labs/session-ledger';
import { argumentOf, decisionRefusal, reasonFit, roomFor, roundOf, taskOf } from '#src/recap/domain/proposal.ts';
import { hexOf, prefixOf, resolveHex, shortHexes } from '#src/recap/domain/short-id.ts';

const LIMITS = { pendingPerSession: countOf(5), roundsPerProposal: countOf(3), argumentChars: countOf(1_200) };

test('the rounds of one chain: a new proposal is round one, a reply follows an asked or rejected one, a fourth is refused', () => {
    assert.deepEqual(roundOf(null, LIMITS), { kind: 'round', round: 1 });
    assert.deepEqual(roundOf({ round: countOf(1), standing: 'asked' }, LIMITS), { kind: 'round', round: 2 });
    assert.deepEqual(roundOf({ round: countOf(2), standing: 'rejected' }, LIMITS), { kind: 'round', round: 3 });
    assert.deepEqual(roundOf({ round: countOf(3), standing: 'asked' }, LIMITS), { kind: 'refused', reason: 'rounds' });
    assert.deepEqual(roundOf({ round: countOf(1), standing: 'accepted' }, LIMITS), { kind: 'refused', reason: 'unknown-reply' });
    assert.deepEqual(roundOf({ round: countOf(1), standing: 'pending' }, LIMITS), { kind: 'refused', reason: 'unknown-reply' });
});

test('five pending are the most; a decision needs a why; a task is the only one of the caller', () => {
    assert.equal(roomFor(countOf(4), LIMITS), null);
    assert.equal(roomFor(countOf(5), LIMITS), 'too-many-pending');
    assert.equal(decisionRefusal('decisions', null), 'decision-needs-why');
    assert.equal(decisionRefusal('decisions', textOf('  ')), 'decision-needs-why');
    assert.equal(decisionRefusal('decisions', textOf('one file')), null);
    assert.equal(decisionRefusal('next', null), null);
    assert.deepEqual(taskOf([]), { kind: 'refused', reason: 'no-task' });
    assert.deepEqual(taskOf([textOf('t1'), textOf('t1')]), { kind: 'task', key: 't1' });
    assert.deepEqual(taskOf([textOf('t1'), textOf('t2')]), { kind: 'refused', reason: 'task-ambiguous' });
});

test('an argument is cut at its limit in characters, and a reason has 1 to 24 words', () => {
    assert.equal(argumentOf(textOf('é'.repeat(1_500)), LIMITS).length, 1_200);
    assert.equal(argumentOf(textOf('  short  '), LIMITS), 'short');
    assert.equal(reasonFit(textOf(Array.from({ length: 24 }, () => 'w').join(' '))), 'fits');
    assert.equal(reasonFit(textOf(Array.from({ length: 25 }, () => 'w').join(' '))), 'long');
    assert.equal(reasonFit(textOf('   ')), 'empty');
});

test('a short id is the shortest hex prefix of at least six digits that no other id shares', () => {
    const base = hexOf(factIdOf('fct_01k2m3n4p5q6r7s8t9v0w1x2y3'));
    const near = hexOf(factIdOf('fct_01k2m3n4p5q6r7s8t9v0w1x2y4'));
    const far = hexOf(factIdOf('fct_7zzzzzzzzzzzzzzzzzzzzzzzzz'));
    const hexes = [base, near, far];
    assert.equal(base.length, 32);
    const shorts = shortHexes(hexes);
    assert.equal(shorts.get(far)?.length, 6);
    assert.ok((shorts.get(base)?.length ?? 0) > 6, 'two ids that share a long prefix need more digits');
    for (const hex of hexes) {
        assert.equal(resolveHex(hexes, textOf(`#${shorts.get(hex)}`)), hex);
    }
    assert.equal(resolveHex(hexes, textOf(`#${base.slice(0, 6)}`)), null, 'a prefix two ids share is not an id');
    assert.equal(resolveHex(hexes, textOf('#abc')), null, 'under six digits is not an id');
    assert.equal(resolveHex(hexes, textOf('#zzzzzz')), null);
    assert.equal(prefixOf(textOf(' #ABCDEF ')), 'abcdef');
});
