import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
    attribute,
    brand,
    chunksOf,
    clean,
    curatorInput,
    documentId,
    element,
    enumerateInput,
    instant,
    isoSecond,
    itemsOf,
    leaf,
    localTime,
    reconcileInput,
    stillTrueOf,
    stubId,
    text,
    textOf,
    transcriptOf,
    turnsOf,
    writerContext,
    CLOSED_SHOWN_MS,
    FULL_WRITER_VIEW,
    TAIL_CHARS,
    TRANSCRIPT_BUDGET,
    numbered,
    severalOf,
    taskFactsOf,
    writerFacts,
    scopeIdOf,
    type Entry,
    type EnumerateMaterial,
    type Fact,
    type LegacyClock as Clock,
    type RecapInput,
    type RecapRequest,
} from '@stateforge-labs/session-ledger';

const t = brand<string, 'Text'>;
const count = brand<number, 'Count'>;
const NOW = 1_700_000_000_000;

describe('xml primitives', () => {
    test('text: plain stays plain; `<` or `&` makes one CDATA section; `]]>` is split', () => {
        assert.equal(text(t('plain words, 1 > 0')), 'plain words, 1 > 0');
        assert.equal(text(t('a < b')), '<![CDATA[a < b]]>');
        assert.equal(text(t('fish & chips')), '<![CDATA[fish & chips]]>');
        assert.equal(text(t('x ]]> y')), '<![CDATA[x ]]]]><![CDATA[> y]]>', 'a lone `]]>` is still forbidden in content');
        assert.equal(text(t('<a>]]></a>')), '<![CDATA[<a>]]]]><![CDATA[></a>]]>');
        assert.equal(text(t('')), '');
    });

    test('clean: terminal escapes, other control characters, lone surrogates and U+FFFE/F go; tabs, newlines and astral characters stay; CR becomes LF', () => {
        assert.equal(clean(t('\u001b[31mred\u001b[0m')), 'red');
        assert.equal(clean(t('a\u0000b\u0001c\u001fd\u007f')), 'abcd\u007f', 'DEL is a legal XML character');
        assert.equal(clean(t('tab\there\nnew\r\nline\rcr')), 'tab\there\nnew\nline\ncr');
        assert.equal(clean(t('x\ud800y\udc00z')), 'xyz');
        assert.equal(clean(t('a\ufffeb\uffffc')), 'abc');
        assert.equal(clean(t('ok 😀 é 日本')), 'ok 😀 é 日本');
    });

    test('attribute: double-quoted, & < > " escaped, every whitespace run one space', () => {
        assert.equal(attribute(t('say "hi" & <go>')), '"say &quot;hi&quot; &amp; &lt;go&gt;"');
        assert.equal(attribute(t('  a\n\tb   c  ')), '"a b c"');
        assert.equal(attribute(t('\u001b[1mbold\u0000')), '"bold"');
    });

    test('element and leaf: attributes in order, null and undefined left out, no children is a self-closing tag', () => {
        assert.equal(element('task', { id: t('t1'), name: null, agents: t('a1 a2'), more: count(0), since: undefined }), '<task id="t1" agents="a1 a2" more="0"/>');
        assert.equal(element('tab', { id: t('x') }, t('<agent/>')), '<tab id="x"><agent/></tab>');
        assert.equal(leaf('turn', { role: 'user' }, t('a < b')), '<turn role="user"><![CDATA[a < b]]></turn>');
        assert.equal(leaf('turn', { role: 'user' }, t('')), '<turn role="user"></turn>');
    });
});

describe('transcript and enumerate XML formatting', () => {
    const clock: Clock = { now: instant(NOW), zone: t('UTC') };
    const tab = { id: t('tab-1'), now: instant(NOW), zone: t('UTC') };
    const entries: readonly Entry[] = [
        { role: 'user', text: textOf('Fix the CI'), at: instant(NOW) },
        { role: 'tool', text: textOf(''), kind: 'edit', what: textOf('src/a.ts') },
        { role: 'tool', text: textOf(''), kind: 'edit', what: textOf('src/b.ts') },
        { role: 'agent', text: textOf('Done'), at: instant(NOW) },
    ];

    test('the items group consecutive tool calls into one burst between the turns', () => {
        const items = itemsOf(entries, clock);
        assert.equal(items.length, 3);
        assert.deepEqual(items.map((item) => item.turn), [true, false, true]);
    });

    test('a transcript names its agent and carries the turns', () => {
        const transcript = transcriptOf(t('claude'), entries, clock, count(60_000));
        assert.match(transcript, /^<transcript agent="claude"/);
        assert.match(transcript, /Fix the CI/);
        assert.match(transcript, /Done/);
    });

    test('a tight budget omits the oldest turns and says how many', () => {
        assert.equal(turnsOf(entries, clock, count(1)).attrs.omitted, 2);
        assert.equal(turnsOf(entries, clock, count(60_000)).attrs.omitted, null);
    });

    test('the enumerate input carries the tab, the chunk and the questions', () => {
        const [chunk] = chunksOf(entries, clock);
        assert.ok(chunk !== undefined);
        const material: EnumerateMaterial = {
            language: t('en'),
            scope: tab,
            agent: t('claude'),
            chunk,
            position: { index: count(1), of: count(1) },
            stubs: [],
            questions: [{ id: t('q1'), text: t('Which file?') }],
        };
        const document = enumerateInput(material);
        assert.match(document, /^<enumerate_input version="1" language="en"/);
        assert.match(document, /<chunk agent="claude" index="1" of="1"/);
        assert.match(document, /<question id="q1">Which file\?<\/question>/);
    });

    test('stub ids count from one', () => {
        assert.equal(stubId(count(0)), 'g1');
        assert.equal(stubId(count(4)), 'g5');
    });
});

describe('curator and writer inputs', () => {
    const CURATOR_NOW = Date.parse('2026-10-07T16:30:00Z');
    const curatorClock = { now: instant(CURATOR_NOW), zone: t('UTC') };
    const RUBRIC = ['- **I1** keep it short', '- **I7** a fact stays true until the transcript says otherwise', '  more of I7', '- **I8** another rule'].join('\n');
    const makeFact = (id: string, over: Partial<Fact> = {}): Fact => ({
        id: brand<string, 'FactId'>(id), task: { scope: scopeIdOf('w1:t1'), key: textOf('t1') }, section: 'now', text: textOf('Fix the <build> & ship'), why: null, ref: null, agent: null, anchor: null,
        firstAt: instant(CURATOR_NOW - 3_600_000), lastAt: instant(CURATOR_NOW), state: 'open', closedWhy: null, closedAt: null, language: textOf('en'), ...over,
    });
    const input: RecapInput = {
        scope: { id: textOf('tab-1'), now: instant(NOW), zone: textOf('UTC') },
        agents: [],
        tasks: [],
        ledgers: [],
        notes: [{ agent: textOf('claude'), kind: 'compaction', at: null, text: textOf('Build is green') }],
        transcripts: [{ agent: textOf('claude'), entries: [{ role: 'user', text: textOf('Fix the CI') }] }],
    };
    const request: RecapRequest = { input, language: textOf('en'), previousLanguage: textOf('en') };

    test('facts are named f1 to fn in the order given, with their times, escaped text and closes', () => {
        const closed = makeFact('b', { state: 'closed', closedWhy: 'done', closedAt: instant(CURATOR_NOW), why: t('shipped') });
        const { document, facts } = curatorInput({ name: t('Docs "&" more'), language: t('es'), rubric: t(RUBRIC), facts: [makeFact('a'), closed], clock: curatorClock });
        assert.equal(documentId(count(0)), 'f1');
        assert.deepEqual([...facts.keys()], ['f1', 'f2']);
        assert.match(document, /^<curator_input version="1">/);
        assert.match(document, /<task name="Docs &quot;&amp;&quot; more" language="es" now="16:30"\/>/);
        assert.match(document, /<fact id="f1" section="now" state="open" first="15:30" last="16:30"><!\[CDATA\[Fix the <build> & ship\]\]><\/fact>/);
        assert.match(document, /<fact id="f2" section="now" state="closed" first="15:30" last="16:30" why="shipped" closed="done" closedat="16:30">/);
    });

    test('an empty ledger is a self-closing element and an unnamed task has no name attribute', () => {
        const { document } = curatorInput({ name: t(''), language: t('en'), rubric: t(RUBRIC), facts: [], clock: curatorClock });
        assert.match(document, /<task language="en" now="16:30"\/>/);
        assert.match(document, /<ledger\/>/);
    });

    test('only the still-true rule of the rubric goes into a reconcile document, with the tail of the transcript', () => {
        assert.equal(stillTrueOf(t(RUBRIC)), '- **I7** a fact stays true until the transcript says otherwise\n  more of I7');
        assert.equal(stillTrueOf(t('- **I1** only')), '');
        assert.ok(TAIL_CHARS > 0);
        const built = reconcileInput({ name: t(''), language: t('en'), rubric: t(RUBRIC), open: [makeFact('a')], tail: [{ role: 'user', text: t('it still fails'), at: instant(CURATOR_NOW) }], clock: curatorClock });
        assert.match(built.document, /<curator_input version="1" mode="reconcile">/);
        assert.match(built.document, /<tail[^>]*>/);
        assert.ok(!built.document.includes('keep it short'));
        assert.match(built.tail, /it still fails/);
        assert.deepEqual([...built.facts.keys()], ['f1']);
    });

    test('the writer context carries the transcript and notes within the default budget and trims when tight', () => {
        const context = writerContext(request);
        assert.equal(TRANSCRIPT_BUDGET, 60_000);
        assert.match(context, /Fix the CI/);
        assert.match(context, /Build is green/);
        assert.ok(writerContext(request, count(1)).length < context.length);
    });

    test('ISO seconds drop milliseconds, local time follows the day, and empty ledgers pass cleanly', () => {
        assert.equal(isoSecond(instant(NOW)), '2023-11-14T22:13:20Z');
        assert.equal(localTime(instant(NOW), instant(NOW), t('UTC')), '22:13');
        assert.equal(localTime(instant(NOW - 2 * 86_400_000), instant(NOW), t('UTC')), '2023-11-12 22:13');
        assert.equal(CLOSED_SHOWN_MS, 2 * 3_600_000);
        const task = { key: 'T-1' } as Parameters<typeof taskFactsOf>[1];
        const ledger = { openOf: () => [], recentlyClosed: () => [] } as unknown as Parameters<typeof taskFactsOf>[0];
        assert.deepEqual(taskFactsOf(ledger, task, instant(NOW)), { key: t('T-1'), open: [], closed: [] });
        assert.deepEqual(writerFacts([], FULL_WRITER_VIEW, instant(NOW)).shown, []);
        assert.equal(numbered([], [], severalOf(false), FULL_WRITER_VIEW, instant(NOW)).byId.size, 0);
    });
});
