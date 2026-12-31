import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
    QUOTE_CHARS,
    brand,
    countOf,
    parseDuration,
    parseHidden,
    parseInstant,
    parseNonEmptyText,
    parseText,
    pieceOf,
    positiveCount,
    quotedIn,
    serializeHidden,
    textOf,
} from '@stateforge-labs/session-ledger';

describe('hidden section codec', () => {
    test('hidden section counts round-trip through their serializer', () => {
        const counts = new Map([['done', positiveCount(20)], ['next', positiveCount(3)]] as const);
        assert.deepEqual([...parseHidden(serializeHidden(counts))], [...counts]);
    });

    test('the hidden codec rejects zero, duplicate, and unknown section counts', () => {
        for (const document of ['<hidden section="done" count="0"/>', '<hidden section="done" count="1"/><hidden section="done" count="2"/>', '<hidden section="mood" count="1"/>']) {
            assert.throws(() => parseHidden(brand<string, 'Text'>(document)));
        }
    });
});

describe('quote matching and clipping', () => {
    test('a quote is found by its words: whitespace, line ends and punctuation do not matter, case does', () => {
        const text = 'The   pipeline\nwas green, then `npm test` failed on part6.';
        assert.ok(quotedIn(textOf('pipeline was green'), textOf(text)));
        assert.ok(quotedIn(textOf('npm  test failed on part6'), textOf(text)));
        assert.ok(!quotedIn(textOf('Pipeline was green'), textOf(text)), 'case is kept');
        assert.ok(!quotedIn(textOf('the pipeline was red'), textOf(text)));
        assert.ok(!quotedIn(textOf('pipe'), textOf(text)), 'half a word is not a word');
        assert.ok(!quotedIn(textOf('  ... '), textOf(text)), 'a quote with no word is in nothing');
    });

    test('a piece of a long text is at most QUOTE_CHARS, starts and ends on word edges, and is a verbatim part of the text', () => {
        const text = Array.from({ length: 80 }, (_, at) => `word${at}`).join(' ');
        for (const at of [0, 300, Number.MAX_SAFE_INTEGER]) {
            const piece = pieceOf(textOf(text), countOf(at));
            assert.ok(piece.length <= QUOTE_CHARS && piece.length > 60, `${at}: ${piece.length}`);
            assert.ok(text.includes(piece));
            assert.ok(/^word\d+/.test(piece) && /word\d+$/.test(piece), piece);
        }
        assert.equal(pieceOf(textOf('  short  ')), 'short');
    });
});

describe('text parsers', () => {
    const NOT_TEXT = [undefined, null, 1, true, {}, [], 1n];
    const BLANK = ['', ' ', '\t\n'];

    test('text accepts any string, the empty one included, and keeps its value', () => {
        assert.deepEqual(parseText(''), { kind: 'ok', value: '' });
        assert.deepEqual(parseText('a pane'), { kind: 'ok', value: 'a pane' });
    });

    test('text refuses every non-string with the not-a-string failure', () => {
        for (const input of NOT_TEXT) {
            assert.deepEqual(parseText(input), { kind: 'err', error: { kind: 'not-a-string' } });
        }
    });

    test('non-empty text accepts a string with a visible character and keeps its value', () => {
        assert.deepEqual(parseNonEmptyText(' x '), { kind: 'ok', value: ' x ' });
    });

    test('non-empty text refuses a blank string with the empty failure', () => {
        for (const input of BLANK) {
            assert.deepEqual(parseNonEmptyText(input), { kind: 'err', error: { kind: 'empty' } });
        }
    });

    test('non-empty text refuses every non-string with the not-a-string failure', () => {
        for (const input of NOT_TEXT) {
            assert.deepEqual(parseNonEmptyText(input), { kind: 'err', error: { kind: 'not-a-string' } });
        }
    });

    test('a good text round-trips unchanged through both parsers', () => {
        const raw = 'w1:t3 — ok';
        const text = parseText(raw);
        const nonEmpty = parseNonEmptyText(raw);
        assert.equal(text.kind === 'ok' && text.value, raw);
        assert.equal(nonEmpty.kind === 'ok' && nonEmpty.value, raw);
    });

    test('the parsers never throw, whatever the input', () => {
        const hostile = { toString: (): never => { throw new Error('boom'); } };
        assert.doesNotThrow(() => parseText(hostile));
        assert.doesNotThrow(() => parseNonEmptyText(hostile));
    });
});

describe('time parsers', () => {
    test('an instant accepts zero and any non-negative finite number, and keeps its value', () => {
        assert.deepEqual(parseInstant(0), { kind: 'ok', value: 0 });
        assert.deepEqual(parseInstant(1_700_000_000_000), { kind: 'ok', value: 1_700_000_000_000 });
    });

    test('a duration accepts zero and any non-negative finite number, and keeps its value', () => {
        assert.deepEqual(parseDuration(0), { kind: 'ok', value: 0 });
        assert.deepEqual(parseDuration(1500), { kind: 'ok', value: 1500 });
    });

    test('an instant and a duration refuse a non-number with the not-a-number failure', () => {
        for (const input of ['5', undefined, null, true, {}]) {
            assert.deepEqual(parseInstant(input), { kind: 'err', error: { kind: 'not-a-number' } });
            assert.deepEqual(parseDuration(input), { kind: 'err', error: { kind: 'not-a-number' } });
        }
    });

    test('an instant and a duration refuse NaN and infinity with the not-a-number failure', () => {
        for (const input of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
            assert.deepEqual(parseInstant(input), { kind: 'err', error: { kind: 'not-a-number' } });
            assert.deepEqual(parseDuration(input), { kind: 'err', error: { kind: 'not-a-number' } });
        }
    });

    test('an instant and a duration refuse a negative number with the out-of-range failure', () => {
        assert.deepEqual(parseInstant(-1), { kind: 'err', error: { kind: 'out-of-range' } });
        assert.deepEqual(parseDuration(-0.5), { kind: 'err', error: { kind: 'out-of-range' } });
    });

    test('a good instant and duration round-trip their values unchanged', () => {
        const at = parseInstant(42);
        const span = parseDuration(7);
        assert.equal(at.kind === 'ok' && at.value, 42);
        assert.equal(span.kind === 'ok' && span.value, 7);
    });
});
