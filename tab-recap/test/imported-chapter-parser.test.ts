import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseImportedChapterItem } from '#src/ports/imported-recaps.ts';

const item = { key: 'k1', section: 'Goals', text: 'ship the port', fact: 'the port is typed', born: true, anchor: null };

test('an imported chapter item parses its strings and its born flag, and refuses a missing flag', () => {
    assert.deepEqual(parseImportedChapterItem(item), { kind: 'ok', value: item });
    assert.deepEqual(parseImportedChapterItem({ ...item, anchor: 'a1' }), { kind: 'ok', value: { ...item, anchor: 'a1' } });
    assert.equal(parseImportedChapterItem({ ...item, born: 'yes' }).kind, 'err');
    assert.equal(parseImportedChapterItem(null).kind, 'err');
});
