import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import {
    byteBudgetOf,
    cleanHandoffText,
    compareIds,
    countOf,
    fitGroups,
    fitRestore,
    fits,
    forbiddenPatternsOf,
    groupedFactsOf,
    groupLinesOf,
    HANDOFF_CLOSED_SHOWN,
    HANDOFF_CLOSED_WINDOW_MS,
    HANDOFF_DONE_SHOWN,
    HANDOFF_GROUP_IDS,
    HANDOFF_LINKS_SHOWN,
    instant,
    OMITTED_KINDS,
    omittedTotal,
    parseByteBudget,
    parseFitting,
    parseHandoffText,
    restoreContentOf,
    restoreTextOf,
    textOf,
    utcMinuteOf,
    vetHandoffText,
} from '@stateforge-labs/session-ledger';
import type { Fact, RestoreFacts, Text } from '@stateforge-labs/session-ledger';
import { factOf } from '@stateforge-labs/session-ledger/testkit';

const AT = Date.parse('2026-10-10T12:00:00Z');
const MINUTE = 60_000;
const FORBIDDEN = forbiddenPatternsOf({ words: [textOf('gizmos?'), textOf('widget')], phrases: [textOf('blue sprocket')] });
const BIG = byteBudgetOf(countOf(16_384));

const fact = (id: string, section: Fact['section'], text: string, at: number, over: Partial<Omit<Fact, 'id'>> = {}): Fact =>
    factOf(id, { section, text: textOf(text), firstAt: instant(at), lastAt: instant(at), ...over });

const factsOf = (open: readonly Fact[], closed: readonly Fact[] = [], ranAt: number | null = AT): RestoreFacts => ({
    at: instant(AT + MINUTE),
    lastRun: ranAt === null ? null : { at: instant(ranAt), cause: 'turn-ended' },
    open,
    closed,
});

const LEDGER = factsOf(
    [
        fact('f1', 'goal', 'Add a cart to the shop', AT - 50 * MINUTE),
        fact('f2', 'done', 'Added cart totals in src/totals.ts', AT - 40 * MINUTE),
        fact('f3', 'decisions', 'Store carts in SQLite', AT - 30 * MINUTE, { why: textOf('the shop already ships SQLite') }),
        fact('f4', 'next', 'Write the checkout form', AT - 20 * MINUTE),
    ],
    [fact('f6', 'needs', 'Wait for the price API key', AT - 45 * MINUTE, { state: 'closed', closedWhy: 'done', closedAt: instant(AT - 5 * MINUTE) })],
);

test('a restore with no last run, or with nothing to say, is the empty string', () => {
    assert.equal(restoreTextOf(factsOf([fact('f1', 'goal', 'x', AT)], [], null), BIG, FORBIDDEN), '');
    assert.equal(restoreTextOf(factsOf([]), BIG, FORBIDDEN), '');
    assert.deepEqual(restoreContentOf(factsOf([]), FORBIDDEN), { kind: 'empty' });
});

test('a ledger that fits is put back as first-person notes, grouped and in order', () => {
    assert.equal(
        restoreTextOf(LEDGER, BIG, FORBIDDEN),
        [
            'These are my notes on where my work stood, last brought up to date at 2026-10-10 12:00Z. They can lag behind what happened after that: I check them against the worktree before I rely on them.',
            '',
            '## Goal',
            '- 2026-10-10 11:10Z Add a cart to the shop',
            '',
            '## Done',
            '- 2026-10-10 11:20Z Added cart totals in src/totals.ts',
            '',
            '## Decisions',
            '- 2026-10-10 11:30Z Store carts in SQLite',
            '  - reason: the shop already ships SQLite',
            '',
            '## Next',
            '- 2026-10-10 11:40Z Write the checkout form',
            '',
            '## Recently closed',
            '- 2026-10-10 11:15Z Wait for the price API key',
            '  - closed: done',
        ].join('\n'),
    );
});

test('a budget too small for even the opening gives the empty string', () => {
    assert.equal(restoreTextOf(LEDGER, byteBudgetOf(countOf(40)), FORBIDDEN), '');
});

test('a tight budget drops the oldest now and next entries first, then done, links and closed, and says how many it left out', () => {
    const open = [
        fact('n1', 'now', 'Older now line that is long enough to cost bytes', AT - 30 * MINUTE),
        fact('n2', 'now', 'Newer now line that is long enough to cost bytes', AT - 10 * MINUTE),
        fact('d1', 'done', 'Finished the done line that is long enough to cost bytes', AT - 40 * MINUTE),
    ];
    const content = restoreContentOf(factsOf(open), FORBIDDEN);
    assert.equal(content.kind, 'content');
    const full = fitRestore(content, BIG);
    assert.equal(full.kind, 'text');
    const bytes = new TextEncoder().encode(full.text).byteLength;
    const tight = fitRestore(content, byteBudgetOf(countOf(bytes - 20)));
    assert.equal(tight.kind, 'text');
    assert.ok(!tight.text.includes('Older now line'));
    assert.ok(tight.text.includes('Newer now line'));
    assert.ok(tight.text.includes('Finished the done line'));
    assert.ok(tight.text.endsWith('1 older note left out'));
    assert.equal(tight.omitted.now, 1);
    assert.equal(omittedTotal(tight.omitted), 1);
    const gone = fitRestore(content, byteBudgetOf(countOf(10)));
    assert.deepEqual(gone, { kind: 'too-large' });
});

test('a restore whose needs alone overflow the budget keeps the goal and the newest needs, and counts the rest as left out', () => {
    const needs = Array.from({ length: 60 }, (_, index) => fact(`n${index}`, 'needs', `Confirm the totals schema for the shop variant number ${index} with the owner`, AT - index * MINUTE));
    const content = restoreContentOf(factsOf([fact('g', 'goal', 'Add a cart to the shop', AT - 90 * MINUTE), ...needs]), FORBIDDEN);
    assert.equal(content.kind, 'content');
    const budget = 1_500;
    const fitted = fitRestore(content, byteBudgetOf(countOf(budget)));
    assert.equal(fitted.kind, 'text');
    assert.ok(new TextEncoder().encode(fitted.text).byteLength <= budget);
    assert.ok(fitted.text.includes('Add a cart to the shop'), 'the goal stays');
    assert.ok(fitted.text.includes('variant number 0 '), 'the newest need stays');
    assert.ok(!fitted.text.includes('variant number 59 '), 'the oldest need goes');
    assert.match(fitted.text, /\d+ older notes left out$/u);
});

test('a handoff never drops a need to fit: it is too large instead', () => {
    const needs = Array.from({ length: 60 }, (_, index) => fact(`n${index}`, 'needs', `Confirm the totals schema for the shop variant number ${index} with the owner`, AT - index * MINUTE));
    const grouped = groupedFactsOf({ at: instant(AT), open: needs, closed: [] }, FORBIDDEN);
    assert.equal(grouped.kind, 'groups');
    const fitted = fitGroups(grouped, byteBudgetOf(countOf(1_500)), (shown) => ({ kind: 'text', text: textOf(shown.groups.flatMap((group) => group.entries.map((entry) => entry.text)).join('\n')), omitted: shown.omitted }));
    assert.deepEqual(fitted, { kind: 'too-large' });
});

test('fitGroups asks for the text again after each drop and stops when nothing is left to drop', () => {
    const grouped = groupedFactsOf({ at: instant(AT), open: [fact('a', 'now', 'one', AT), fact('b', 'next', 'two', AT)], closed: [] }, FORBIDDEN);
    assert.equal(grouped.kind, 'groups');
    const seen: number[] = [];
    const fitted = fitGroups(grouped, byteBudgetOf(countOf(5)), (shown) => {
        seen.push(shown.groups.flatMap((group) => group.entries).length);
        return { kind: 'text', text: textOf('x'.repeat(10)), omitted: shown.omitted };
    });
    assert.deepEqual(seen, [2, 1, 0]);
    assert.deepEqual(fitted, { kind: 'too-large' });
    assert.deepEqual(grouped.groups.map((group) => group.id), [...HANDOFF_GROUP_IDS]);
});

test('grouping caps done, links and closed, drops forbidden words, and refuses an empty ledger', () => {
    const many = Array.from({ length: HANDOFF_DONE_SHOWN + 2 }, (_, index) => fact(`d${index}`, 'done', `step ${index}`, AT - index * MINUTE));
    const grouped = groupedFactsOf({ at: instant(AT), open: [...many, fact('x', 'now', 'ask the gizmo about it', AT)], closed: [] }, FORBIDDEN);
    assert.equal(grouped.kind, 'groups');
    assert.equal(grouped.kind, 'groups');
    assert.equal(grouped.groups.find((group) => group.id === 'done')?.entries.length, HANDOFF_DONE_SHOWN);
    assert.equal(grouped.groups.find((group) => group.id === 'done')?.capped, 2);
    assert.equal(grouped.withheld, 1);
    assert.deepEqual(groupedFactsOf({ at: instant(AT), open: [], closed: [] }, FORBIDDEN), { kind: 'refused', reason: 'ledger-empty' });
    assert.deepEqual(groupedFactsOf({ at: instant(AT), open: [fact('x', 'now', 'the gizmo', AT)], closed: [] }, FORBIDDEN), { kind: 'refused', reason: 'content-empty' });
    assert.equal(HANDOFF_LINKS_SHOWN, 15);
    assert.equal(HANDOFF_CLOSED_SHOWN, 15);
    assert.equal(HANDOFF_CLOSED_WINDOW_MS, 2 * 3_600_000);
});

test('handoff text is cleaned of controls, joined whitespace and lone surrogates, and vetted against the forbidden words', () => {
    assert.equal(cleanHandoffText(textOf('  a\u0000b\n\tc \uD800 d  ')), 'ab c � d');
    assert.equal(parseHandoffText(3).kind, 'err');
    assert.equal(vetHandoffText(cleanHandoffText(textOf('open the gizmos')), FORBIDDEN).kind, 'err');
    assert.equal(vetHandoffText(cleanHandoffText(textOf('the blue sprocket here')), FORBIDDEN).kind, 'err');
    assert.equal(vetHandoffText(cleanHandoffText(textOf('fix the build')), FORBIDDEN).kind, 'ok');
});

test('a byte budget is a positive safe integer, and fits is inclusive', () => {
    assert.equal(parseByteBudget(0).kind, 'err');
    assert.equal(parseByteBudget('1').kind, 'err');
    assert.equal(parseByteBudget(1.5).kind, 'err');
    assert.equal(parseByteBudget(8).kind, 'ok');
    assert.throws(() => byteBudgetOf(countOf(0)), RangeError);
    assert.equal(fits(byteBudgetOf(countOf(8)), countOf(8)), true);
    assert.equal(fits(byteBudgetOf(countOf(8)), countOf(9)), false);
    assert.equal(parseFitting('yes').kind, 'err');
});

test('minutes are printed in UTC, ids compare as strings, and a group prints its entries under its heading', () => {
    assert.equal(utcMinuteOf(instant(AT)), '2026-10-10 12:00Z');
    assert.equal(compareIds(factOf('a').id, factOf('b').id), -1);
    assert.equal(compareIds(factOf('b').id, factOf('a').id), 1);
    assert.equal(compareIds(factOf('a').id, factOf('a').id), 0);
    assert.deepEqual(OMITTED_KINDS, ['done', 'links', 'closed', 'now', 'next', 'withheld']);
    const grouped = groupedFactsOf({ at: instant(AT), open: [fact('a', 'goal', 'Ship', AT)], closed: [] }, FORBIDDEN);
    assert.equal(grouped.kind, 'groups');
    const goal = grouped.groups.find((group) => group.id === 'goal');
    assert.ok(goal);
    assert.deepEqual(groupLinesOf(goal), ['', '## Goal', '- 2026-10-10 12:00Z Ship']);
});

test('the rendered minute is the UTC minute under a non-UTC time zone', () => {
    const millis = Date.parse('2026-10-11T07:30:00Z');
    const script = `import { utcMinuteOf } from ${JSON.stringify(pathToFileURL(join(import.meta.dirname, '..', '..', 'src', 'recap', 'restore', 'utc-minute.ts')).href)};
process.stdout.write(utcMinuteOf(${millis}));`;
    const child = spawnSync(process.execPath, ['--eval', script], { encoding: 'utf8', env: { ...process.env, TZ: 'America/Los_Angeles' } });
    assert.equal(child.status, 0, child.stderr);
    assert.equal(child.stdout, '2026-10-11 07:30Z');
    assert.equal(utcMinuteOf(instant(millis)), '2026-10-11 07:30Z');
});

test('only the handoff text module makes the HandoffText brand', () => {
    const src = join(import.meta.dirname, '..', '..', 'src');
    const casting = readdirSync(src, { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.ts'))
        .filter((file) => /\bas\s+HandoffText\b|Brand<string,\s*'HandoffText'>/u.test(readFileSync(join(src, file), 'utf8')));
    assert.deepEqual(casting, [join('recap', 'restore', 'handoff-sanitize.ts')]);
});

test('with an ids option each entry carries its mark and a closing line ends the text, within the budget; without it the text is unchanged', () => {
    const ids = { mark: (id: Fact['id']): Text => textOf(`#${id}`), closing: textOf('Look notes up with the tools.') };
    const marked = restoreTextOf(LEDGER, BIG, FORBIDDEN, ids);
    assert.ok(marked.includes('- 2026-10-10 11:10Z #f1 Add a cart to the shop'));
    assert.ok(marked.includes('- 2026-10-10 11:15Z #f6 Wait for the price API key'));
    assert.ok(marked.endsWith('\n\nLook notes up with the tools.'));
    assert.equal(restoreTextOf(LEDGER, BIG, FORBIDDEN, null), restoreTextOf(LEDGER, BIG, FORBIDDEN));
    const plain = new TextEncoder().encode(restoreTextOf(LEDGER, BIG, FORBIDDEN)).byteLength;
    const tight = restoreTextOf(LEDGER, byteBudgetOf(countOf(plain)), FORBIDDEN, ids);
    assert.ok(new TextEncoder().encode(tight).byteLength <= plain, 'the marks and the closing line are inside the budget');
    assert.ok(tight.endsWith('Look notes up with the tools.'));
});
