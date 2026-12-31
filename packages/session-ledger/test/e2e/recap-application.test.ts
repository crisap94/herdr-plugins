import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
    ADVANCED,
    ASK_BACK_CHARS,
    CHUNK_CHARS,
    CONTEXT_CHARS,
    FRESH,
    FULL_WRITER_VIEW,
    MAX_FACT_QUESTIONS,
    MAX_STUBS,
    NOT_ADVANCED,
    NO_SECTIONS,
    OLD_CONTRACT,
    RECONCILE_EVERY,
    Reconciling,
    SEEN_BEFORE,
    THIN_CHARS,
    WHY_WORDS,
    anchorSource,
    answerTextOf,
    answeredBy,
    askBackFor,
    brand,
    candidatesOf,
    capStubs,
    chunksOf,
    clipHead,
    clipTurn,
    correctionDocument,
    cursorOf,
    deduplicated,
    enumerate,
    enumerateAsked,
    extract,
    extractPiped,
    factIdOf,
    forTask,
    grewOf,
    groundOf,
    headlineOf,
    inputOf,
    instant,
    judge,
    keptOf,
    marksOf,
    newestOf,
    numbered,
    objectIn,
    parseAnswer,
    parseFields,
    parseHidden,
    parseText,
    positiveCount,
    reconcileRequest,
    reconcileTask,
    refusedIn,
    renderRecap,
    retryFor,
    scopeIdOf,
    sectionOf,
    serializeHidden,
    sessionKeyOf,
    severalOf,
    tidy,
    touchedFiles,
    triggersOf,
    wanted,
    type AgentTurns,
    type AnswerGround,
    type Chunk,
    type Correction,
    type Curated,
    type Curators,
    type Entry,
    type EnumerateRun,
    type Enumerated,
    type Fact,
    type Ground,
    type InputCandidate,
    type InputFact,
    type LegacyEnumerator as Enumerator,
    type LegacyFollowedSession as FollowedSession,
    type LegacyRecapWritten as RecapWritten,
    type LegacyWriter as Writer,
    type Operation,
    type RecapInput,
    type RecapRequest,
    type ReconcilingDeps,
    type Resolving,
    type SessionCursor,
    type Stub,
    type TaskGround,
    type Text,
    type Written,
} from '@stateforge-labs/session-ledger';
import { agentKind, cursorAt, sourcePath } from '@stateforge-labs/session-ledger/testkit';

const textOf = brand<string, 'Text'>;
const count = brand<number, 'Count'>;
const usd = brand<number, 'Usd'>;
const tabOf = brand<string, 'ScopeId'>;
const boundaryOf = brand<boolean, 'Boundary'>;
const NOW = instant(1_700_000_000_000);
const event = (turns: number, boundary: boolean): RecapWritten => ({ scope: tabOf('w1:t1'), turns: count(turns), boundary: boundaryOf(boundary) });
const parsedText = (value: string): Text => {
    const parsed = parseText(value);
    if (parsed.kind !== 'ok') throw new Error('not text');
    return parsed.value;
};
const laneOf = (pane: string): FollowedSession => ({ key: brand<string, 'SessionKey'>(pane), scope: brand<string, 'ScopeId'>('tab-1'), workspace: brand<string, 'WorkspaceId'>('w1'), agent: brand<string, 'HarnessKind'>('claude'), status: 'working', session: null, cwd: null, title: null, since: null });

describe('answers and reconciling', () => {
    const entries: readonly Entry[] = [
        { role: 'user', text: textOf('please add the retry to the uploader before friday') },
        { role: 'agent', text: textOf('done, retry added') },
    ];
    const ground: AnswerGround = { agent: textOf('claude'), entries, stubs: [], clock: { now: NOW, zone: textOf('UTC') } };
    const writer = (said: Curated, asked: string[]): Curators => ({ backend: textOf('fake/test'), write: (document) => { asked.push(document); return Promise.resolve(said); } });
    const depsOf = (over: Partial<ReconcilingDeps>, logs: string[]): ReconcilingDeps => ({
        ledger: { openOf: () => [], recentlyClosed: () => [], allOf: () => [], keysOf: () => [], historyOf: () => [] },
        stories: { read: () => null, keep: () => ({ changed: [], refused: [] }) },
        writer: () => null,
        clock: () => NOW,
        zone: () => textOf('UTC'),
        language: () => textOf('en'),
        rubric: textOf('rubric'),
        log: (line): void => { logs.push(line); },
        ...over,
    });

    test('an answer keeps a candidate whose anchor is quoted and counts the ones it loses', () => {
        const answer = JSON.stringify({ candidates: [{ section: 'next', text: 'add the retry', why: 'asked', anchor: 'add the retry to the uploader' }, { section: 'next', text: 'no anchor here' }, 'junk'], skip: [{ stub: 'g1', reason: ' not needed ' }, { stub: 'g2', reason: ' ' }] });
        const got = answeredBy(textOf(`here: ${answer}`), ground);
        assert.ok(got);
        assert.deepEqual(got.candidates.map((one) => [one.section, one.text, one.why, one.anchor, one.agent, one.flagged]), [['next', 'add the retry', 'asked', 'add the retry to the uploader', 'claude', false]]);
        assert.equal(got.lost, 2);
        assert.deepEqual([...got.skipped], [['g1', 'not needed']]);
    });

    test('an answer that is not an object with candidates is refused whole', () => {
        assert.equal(answeredBy(textOf('nothing'), ground), null);
        assert.equal(answeredBy(textOf('{"candidates":"x"}'), ground), null);
        assert.equal(answeredBy(textOf('{"skip":[]}'), ground), null);
    });

    test('a reconcile is due every N turns or at once after a boundary, and settles back to zero', () => {
        const reconciling = new Reconciling(depsOf({ every: () => count(3) }, []));
        assert.equal(reconciling.due(event(2, false)), false);
        assert.equal(reconciling.due(event(1, false)), true);
        reconciling.settle(tabOf('w1:t1'));
        assert.equal(reconciling.due(event(2, false)), false);
        assert.equal(reconciling.due(event(0, true)), true);
        assert.equal(RECONCILE_EVERY, 8);
        assert.equal(new Reconciling(depsOf({}, [])).due(event(7, false)), false);
        assert.equal(new Reconciling(depsOf({}, [])).due(event(8, false)), true);
    });

    test('a task with no tail reader or no writer is not reconciled', async () => {
        const lanes = [{ key: sessionKeyOf('w1:p1'), agent: agentKind('claude'), transcript: sourcePath('t'), cursor: cursorAt(0), tail: null, title: null, lastPrompt: null, harnessRecap: null }];
        const target = { id: textOf('t1'), name: textOf('goal'), sessions: [] };
        assert.equal(await new Reconciling(depsOf({}, [])).task(tabOf('w1:t1'), target, lanes, 'open'), false);
    });

    test('a reconcile with no open fact asks nothing, and an empty answer keeps nothing', async () => {
        const [logs, asked] = [[] as string[], [] as string[]];
        const parts = { writer: writer({ kind: 'curated', text: textOf('{"ops":[]}') }, asked), stories: depsOf({}, logs).stories, language: textOf('en'), rubric: textOf('r'), clock: { now: instant(1), zone: textOf('UTC') }, log: (line: string): void => { logs.push(line); } };
        await reconcileTask(parts, { scope: tabOf('w1:t1'), key: textOf('t1'), name: textOf('goal'), facts: [], tail: entries, agents: [] });
        assert.deepEqual(asked, []);
        assert.deepEqual(logs, []);
    });

    test('only a plain object is read as the fields of an answer', () => {
        assert.deepEqual(parseFields({ a: 1 }), { a: 1 });
        assert.equal(parseFields([1]), null);
        assert.equal(parseFields(null), null);
        assert.equal(parseFields('x'), null);
    });
});

describe('enumeration and extraction', () => {
    const candidate = (value: string, flagged: boolean): InputCandidate => ({ section: 'next', text: textOf(value), why: null, ref: null, at: null, anchor: textOf(value), agent: textOf('claude'), flagged: brand<boolean, 'Flagged'>(flagged) });
    const silentEnumerator = (): Enumerator => ({ backend: textOf('fake'), job: textOf('enumerate'), write: async (): Promise<Enumerated> => ({ kind: 'unknown', why: { why: 'not-found', what: textOf('model') } }) });
    const enumRun = (enumerator: Enumerator): EnumerateRun => ({ enumerator, language: textOf('en'), scope: { id: textOf('tab-1'), now: NOW, zone: textOf('UTC') }, log: () => undefined });
    const turns: readonly AgentTurns[] = [{ agent: textOf('claude'), entries: [{ role: 'user', text: textOf('Fix the CI') }] }];

    test('duplicates keep the first candidate and a model candidate replaces a flagged twin', () => {
        const flagged = candidate('Ship the parser fix', true);
        const modelled = candidate('Ship the parser fix', false);
        assert.deepEqual(deduplicated([flagged, modelled]), [modelled]);
        assert.deepEqual(deduplicated([modelled, flagged]), [modelled]);
        assert.equal(ASK_BACK_CHARS, 24_000);
    });

    test('enumerate and enumerateAsked handle empty turns and failed backends', async () => {
        assert.equal((await enumerate(enumRun(silentEnumerator()), turns)).failed, 'fake gave none (model not found)');
        assert.deepEqual(await enumerate(enumRun(silentEnumerator()), []), { candidates: [], cost: usd(0), chunks: count(0), chars: count(0), failed: null });
        assert.deepEqual(await enumerateAsked(enumRun(silentEnumerator()), [], []), { candidates: [], cost: usd(0), chunks: count(1), chars: count(0), failed: null });
        assert.equal((await enumerateAsked(enumRun(silentEnumerator()), turns, [])).failed, 'fake gave none (model not found)');
    });

    test('the correction document names the tab, the problems and the refused operations', () => {
        const input: RecapInput = { scope: { id: textOf('tab-1'), now: NOW, zone: textOf('UTC') }, agents: [], tasks: [], ledgers: [], notes: [], transcripts: [] };
        const retry: Correction = { refused: [], problems: [textOf('the fact id is unknown')], facts: [], tasks: brand<boolean, 'Several'>(false) };
        const document = correctionDocument({ input, language: textOf('en'), previousLanguage: textOf('en'), retry });
        assert.match(document, /<correction_input/);
        assert.match(document, /<tab id="tab-1"/);
        assert.match(document, /the fact id is unknown/);
    });

    const extractGround: Ground = {
        gates: [], now: instant(10 * 3_600_000), facts: new Map(),
        resolving: { tasks: [textOf('t1')], agents: [], taskOf: new Map(), turns: [], clock: { now: instant(10 * 3_600_000), zone: textOf('UTC') } },
        grounds: [{ key: textOf('t1'), scope: textOf('w1:t1'), shown: new Map(), open: [], closedLately: [], source: textOf('go'), language: textOf('en'), agents: [] }],
    };
    const extractRequest: RecapRequest = { input: { scope: { id: textOf('w1:t1'), now: instant(10 * 3_600_000), zone: textOf('UTC') }, agents: [], tasks: [], ledgers: [], notes: [], transcripts: [] }, language: textOf('en'), previousLanguage: textOf('en') };
    const writing = (answers: readonly string[], contract: Writer['contract'] = 'strict'): { summarizer: Writer; calls: RecapRequest[] } => {
        const calls: RecapRequest[] = [];
        const write = (asked: RecapRequest): Promise<Written> => {
            calls.push(asked);
            return Promise.resolve({ kind: 'written', text: textOf(answers[Math.min(calls.length - 1, answers.length - 1)] ?? ''), costUsd: usd(0.5) });
        };
        return { summarizer: { backend: textOf('fake'), contract, write }, calls };
    };

    test('extract keeps ops, retries invalid answers once, and flags the old contract', async () => {
        const okRun = writing([JSON.stringify({ ops: [{ op: 'add', section: 'done', text: 'Wrote the gates', anchor: 'go' }] })]);
        const done = await extract(okRun.summarizer, extractRequest, extractGround);
        assert.equal(okRun.calls.length, 1);
        assert.ok(done.kind === 'ops');
        assert.deepEqual([done.cost, done.tasks.map((each) => [each.task, each.ops.length])], [0.5, [['t1', 1]]]);

        const badRun = writing(['not json']);
        const failed = await extract(badRun.summarizer, extractRequest, extractGround);
        assert.equal(badRun.calls.length, 2);
        assert.ok(failed.kind === 'failed');
        assert.equal(failed.cost, 1);
        assert.match(failed.error, /the writer's answer was not usable/);

        const oldRun = writing([JSON.stringify({ goal: 'x', now: [] })], 'free-text');
        const old = await extract(oldRun.summarizer, extractRequest, extractGround);
        assert.ok(old.kind === 'failed');
        assert.equal(old.error, OLD_CONTRACT);
        assert.equal(OLD_CONTRACT, textOf('custom writer must answer operations (see README)'));
    });
});

describe('operations, judging, and retries', () => {
    const resolving: Resolving = { tasks: [textOf('t1'), textOf('t2')], agents: [], taskOf: new Map([[textOf('f1'), textOf('t2')]]), turns: [], clock: { now: NOW, zone: textOf('UTC') } };
    const fact: Fact = { id: brand<string, 'FactId'>('fact-1'), task: { scope: scopeIdOf('w1:t1'), key: textOf('t1') }, section: 'next', text: textOf('ship the uploader'), why: null, ref: null, agent: null, anchor: null, firstAt: instant(1), lastAt: instant(1), state: 'open', closedWhy: null, closedAt: null, language: textOf('en') };
    const ground: TaskGround = { key: textOf('t1'), scope: textOf('w1:t1'), shown: new Map([[textOf('f1'), fact]]), open: [fact], closedLately: [], source: textOf('ship the uploader'), language: textOf('en'), agents: [] };
    const closeUnknown: Operation = { op: 'close', id: factIdOf('f9'), why: 'done' };
    const closeKnown: Operation = { op: 'close', id: factIdOf('f1'), why: 'done' };

    test('an answer parses adds, updates and closes, routes them to their task and lists what it could not read', () => {
        const raw = JSON.stringify({ ops: [{ op: 'add', section: 'next', text: 'ship the uploader', why: 'asked', task: 't2' }, { op: 'update', id: ' f1 ', text: 'ship it now' }, { op: 'close', id: 'f1', why: 'done' }, { op: 'add', section: 'nowhere', text: 'x' }, { op: 'rename' }, 'junk'] });
        const answer = parseAnswer(textOf(`here: ${raw}`), resolving);
        assert.ok(answer.kind === 'ops');
        assert.deepEqual(answer.ops.map((each) => [each.task, each.op.op]), [['t2', 'add'], ['t1', 'update'], ['t2', 'close']]);
        assert.equal(answer.problems.length, 3);
        assert.match(answer.problems[1] ?? '', /"rename" is not an operation/u);
        assert.equal(WHY_WORDS, 24);
        assert.deepEqual(parseAnswer(textOf('nothing'), resolving), { kind: 'invalid', why: 'the answer holds no JSON object' });
        assert.deepEqual(parseAnswer(textOf('{"goal":"x"}'), resolving), { kind: 'old-shape' });
        assert.deepEqual(parseAnswer(textOf('{"other":1}'), resolving), { kind: 'invalid', why: 'the JSON object has no "ops" list' });
    });

    test('judging resolves shown ids, refuses unknown ones, and builds retry documents', () => {
        const judged = judge([], [closeKnown, closeUnknown], ground, instant(5));
        assert.deepEqual(judged.kept.map((op) => (op.op === 'close' ? op.id : null)), ['fact-1']);
        assert.equal(judged.refused.length, 1);
        assert.match(judged.refused[0]?.reason ?? '', /refused by the ledger/u);
        assert.equal(refusedIn([judged, judged]), 2);
        const tasked = keptOf([judged], [ground]);
        assert.deepEqual(tasked.map((each) => each.task), ['t1']);
        assert.equal(forTask(tasked, textOf('t1')).length, 1);
        assert.equal(forTask(tasked, textOf('t2')).length, 0);

        const onlyUnknown = judge([], [closeUnknown], ground, instant(5));
        const inputFact: InputFact = { id: textOf('f1'), section: 'next', text: textOf('ship the uploader'), state: 'open', first: instant(1), last: instant(1), why: null, ref: null, anchor: null, agent: null, closed: null };
        const retry = retryFor([onlyUnknown], { tasks: [ground], facts: new Map([[textOf('f1'), inputFact]]) }, [textOf('one problem')]);
        assert.deepEqual(retry.refused.map((each) => [each.task, each.operation.op, each.reasons.length]), [['t1', 'close', 1]]);
        assert.deepEqual(retry.problems, ['one problem']);
        assert.equal(retry.tasks, false);
        assert.equal(count(retry.refused.length), 1);
    });
});

describe('helpers and transcript shapes', () => {
    const HELPER_NOW = instant(1_000_000);
    const clock = { now: HELPER_NOW, zone: textOf('UTC') };
    const input: RecapInput = {
        scope: { id: textOf('tab-1'), now: HELPER_NOW, zone: textOf('UTC') },
        agents: [],
        tasks: [],
        ledgers: [],
        notes: [{ agent: textOf('claude'), kind: 'compaction', at: null, text: textOf('Build is green') }],
        transcripts: [{ agent: textOf('claude'), entries: [{ role: 'user', text: textOf('Fix the CI') }] }],
    };
    const stub = (kind: Stub['kind'], anchor: string): Stub => ({ kind, section: 'done', ref: null, anchor: parsedText(anchor), at: null });
    const fact: InputFact = { id: parsedText('f1'), section: 'decisions', text: parsedText('use sqlite storage'), state: 'open', first: instant(1), last: instant(1), why: null, ref: null, anchor: null, agent: null, closed: null };

    test('anchor source, candidates, touched files, reconcile budget, hidden counts and marks', async () => {
        assert.equal(anchorSource(input), 'Fix the CI Build is green');
        assert.equal(candidatesOf(input), '');
        assert.match(candidatesOf({ ...input, candidates: [{ section: 'next', text: textOf('bump to v2'), why: textOf('asked'), ref: textOf('src/a.ts'), at: null, anchor: textOf('anchor'), agent: textOf('claude'), flagged: brand<boolean, 'Flagged'>(false) }] }), /<candidates>[\s\S]*bump to v2[\s\S]*<\/candidates>/u);

        const edit = (path: string): Entry => ({ role: 'tool', kind: 'edit', text: textOf(path) });
        assert.deepEqual(touchedFiles([edit('a.ts'), edit('b.ts'), edit('a.ts'), edit('c.ts'), edit('d.ts'), edit('e.ts'), edit('f.ts')]), ['a.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts']);
        assert.deepEqual(touchedFiles([{ role: 'user', text: textOf('hello') }]), []);

        const big = (word: string): Entry => ({ role: 'agent', text: textOf(word.repeat(Math.floor(Number(CONTEXT_CHARS) * 2 / 3))) });
        const kept = (entries: readonly Entry[]): readonly string[] =>
            reconcileRequest({ input: { ...input, transcripts: [{ agent: textOf('claude'), entries }] }, language: textOf('en'), previousLanguage: textOf('en') }, []).input.transcripts.flatMap((lane) => lane.entries.map((entry) => entry.text.slice(0, 1)));
        assert.deepEqual(kept([big('x'), big('y')]), ['y']);
        assert.deepEqual(kept([{ role: 'user', text: textOf('old') }, { role: 'agent', text: textOf('new') }]), ['o', 'n']);
        assert.equal(kept([big('z')]).length, 1);

        const counts = new Map([['next', positiveCount(2)], ['goal', positiveCount(1)]] as const);
        const hiddenDoc = serializeHidden(new Map(counts));
        assert.equal(hiddenDoc, '\n <hidden section="goal" count="1"/>\n <hidden section="next" count="2"/>');
        assert.deepEqual([...parseHidden(hiddenDoc).entries()].map(([section, n]) => [section, Number(n)]), [['goal', 1], ['next', 2]]);
        assert.throws(() => parseHidden(textOf('<hidden section="goal" count="0"/>')));

        const chunk: Chunk = { kind: 'chunk', entries: [], title: null, lastPrompt: null, harnessRecap: null, notes: [{ kind: 'compaction', at: instant(1), text: textOf('first') }, { kind: 'compaction', at: instant(2), text: textOf('second') }], grew: grewOf(false), position: { cursor: cursorOf(4), tail: null }, marks: [{ kind: 'compacted', at: null, tokensBefore: count(10) }, { kind: 'compaction-failed', at: instant(5) }] };
        assert.deepEqual(marksOf([{ session: { key: brand<string, 'SessionKey'>('p1') }, chunk }], HELPER_NOW, ADVANCED), [{ key: 'p1', at: HELPER_NOW, cursor: 4, tokensBefore: 10 }]);
        assert.deepEqual(marksOf([{ session: { key: brand<string, 'SessionKey'>('p1') }, chunk }], HELPER_NOW, NOT_ADVANCED), []);

        const cursor: SessionCursor = { key: sessionKeyOf('p1'), agent: agentKind('claude'), transcript: sourcePath('t'), cursor: cursorAt(0), tail: null, title: null, lastPrompt: null, harnessRecap: textOf('Recap text') };
        const built = await inputOf([{ session: laneOf('p1'), cursor, chunk, fresh: FRESH }, { session: laneOf('p2'), cursor, chunk, fresh: SEEN_BEFORE }], { scope: textOf('tab-1'), repos: {} as never, now: HELPER_NOW, tasks: [], facts: [], writerView: FULL_WRITER_VIEW });
        assert.deepEqual(built.input.agents.map((agent) => agent.id), ['a1', 'a2']);
        assert.deepEqual(built.input.transcripts.map((one) => one.agent), ['a1', 'a2']);
        assert.deepEqual(built.input.notes.filter((note) => note.agent === 'a1').map((note) => [note.kind, note.text]), [['away_summary', 'Recap text'], ['compaction', 'second']]);
        assert.deepEqual(built.input.notes.filter((note) => note.agent === 'a2').map((note) => [note.kind, note.text]), [['compaction', 'second']]);

        assert.equal(sectionOf(textOf('## Waiting on you')), 'needs');
        assert.equal(sectionOf(textOf('## Próximos pasos')), 'next');
        assert.equal(sectionOf(textOf('## Goals')), 'goal');
        assert.equal(sectionOf(textOf('## Random')), null);

        const numbering = numbered([], [], severalOf(false), FULL_WRITER_VIEW, HELPER_NOW);
        const pipedGround = groundOf({ scope: textOf('tab-1'), tasks: [{ id: textOf('task-1'), name: textOf('CI'), sessions: [] }], built: { input, numbering }, entries: [], ledger: { openOf: () => [], recentlyClosed: () => [], allOf: () => [] } as never, now: HELPER_NOW, language: textOf('en') });
        assert.equal(pipedGround.now, HELPER_NOW);
        assert.deepEqual(pipedGround.grounds.map((one) => one.key), ['task-1']);
        const result = await extractPiped({ backend: 'test', contract: { contract: 'free-text', enumerates: false, envScrub: [] }, write: async () => ({ kind: 'written', text: JSON.stringify({ ops: [] }), costUsd: 0 }) } as never, { input, language: textOf('en'), previousLanguage: textOf('en') }, pipedGround, { pipeline: 'one', enumerator: null, log: () => {} });
        assert.equal(result.kind, 'ops');
        if (result.kind === 'ops') {
            assert.deepEqual(result.tasks.flatMap((task) => task.ops), []);
        }
        const emptyResult = await extractPiped({ backend: 'test', contract: { contract: 'free-text', enumerates: false, envScrub: [] }, write: async () => ({ kind: 'written', text: '', costUsd: 0 }) } as never, { input, language: textOf('en'), previousLanguage: textOf('en') }, pipedGround, { pipeline: 'one', enumerator: null, log: () => {} });
        assert.equal(emptyResult.kind, 'failed');
    });

    test('ask-back, triggers and recap rendering', () => {
        assert.equal(THIN_CHARS, 2_000);
        assert.equal(MAX_FACT_QUESTIONS, 5);
        assert.equal(wanted({ chunks: count(1), chars: count(100), candidates: [] }), false);
        assert.equal(wanted({ chunks: count(2), chars: count(100), candidates: [] }), true);
        assert.equal(wanted({ chunks: count(1), chars: count(5_000), candidates: [] }), true);
        const questions = askBackFor({ chunks: count(2), chars: count(100), candidates: [], open: [fact], said: parsedText('we will use sqlite storage now') });
        assert.equal(questions[0]?.id, 'q1');
        assert.ok(questions.some((question) => question.text === 'What changed about the open fact "use sqlite storage"?'));
        assert.deepEqual(askBackFor({ chunks: count(1), chars: count(100), candidates: [], open: [fact], said: parsedText('') }), []);

        const triggerEntries: Entry[] = [
            { role: 'tool', kind: 'shell', text: parsedText('git commit -m "ship it"') },
            { role: 'tool', kind: 'shell', text: parsedText('npm test: Error: boom') },
            { role: 'user', text: parsedText('Should we ship?') },
            { role: 'tool', kind: 'edit', text: parsedText('src/a.ts') },
            { role: 'tool', kind: 'read', text: parsedText('src/b.ts') },
        ];
        const stubs = triggersOf(triggerEntries);
        assert.deepEqual(stubs.map((one) => one.kind), ['commit', 'error', 'question', 'edit']);
        assert.equal(stubs[0]?.section, 'done');
        assert.equal(stubs[2]?.section, 'needs');
        assert.equal(MAX_STUBS, 12);
        assert.deepEqual(capStubs([stub('edit', 'e'), stub('commit', 'c'), stub('question', 'q')], count(2)).map((one) => one.anchor), ['c', 'q']);
        assert.deepEqual(capStubs([stub('edit', 'e'), stub('commit', 'c'), stub('question', 'q')], count(1)).map((one) => one.anchor), ['c']);

        assert.equal(tidy(parsedText('- **Ship**   the build  ')), 'Ship the build');
        assert.equal(tidy(parsedText('none')), '');
        assert.equal(tidy(parsedText('a b c d e f g h i j k l m n o p q'), count(4)), 'a b c d…');
        assert.deepEqual(objectIn(parsedText('note {"goal":"x"} trailing')), { goal: 'x' });
        assert.equal(objectIn(parsedText('no braces here')), undefined);
        assert.equal(answerTextOf(parsedText('{"a":1}')), '{"a":1}');
        assert.equal(answerTextOf(parsedText('here: {"goal":"x"}')), '{"goal":"x"}');
        assert.equal(answerTextOf(parsedText('plain words')), 'plain words');
        const sections = { ...NO_SECTIONS, goal: parsedText('Ship'), needs: [parsedText('Approve it')], now: [parsedText('Testing')] };
        assert.equal(renderRecap(sections, 'en').split('\n')[0], '## Goal');
        assert.match(renderRecap(sections, 'en'), /- Approve it/u);
        assert.deepEqual(headlineOf(sections), { kind: 'needs', text: 'Approve it' });
        assert.deepEqual(headlineOf({ ...NO_SECTIONS, now: [parsedText('Testing')] }), { kind: 'now', text: 'Testing' });
        assert.equal(headlineOf(NO_SECTIONS), null);
    });

    test('chunking and clipping keep whole pieces and fit limits', () => {
        assert.equal(CHUNK_CHARS, 6_000);
        const simpleEntries: Entry[] = [{ role: 'user', text: parsedText('first question'), at: HELPER_NOW }, { role: 'agent', text: parsedText('first answer') }, { role: 'user', text: parsedText('second question') }, { role: 'agent', text: parsedText('second answer') }];
        assert.ok(chunksOf(simpleEntries, clock, count(120)).length >= 1);
        assert.equal(chunksOf(simpleEntries, clock, count(120)).flatMap((chunk) => chunk.entries).length, simpleEntries.length);
        assert.equal(chunksOf(simpleEntries, clock).length, 1);
        assert.equal(newestOf([], clock, count(100)), null);
        assert.ok(newestOf(simpleEntries, clock, count(10_000))?.markup.includes('second answer'));

        const longEntries: Entry[] = [];
        for (let turn = 0; turn < 6; turn += 1) {
            longEntries.push({ role: 'user', text: parsedText(`question ${turn}`), at: instant(1_000_000 + turn) }, { role: 'agent', text: parsedText(`answer ${turn} ${'word '.repeat(40)}`) });
        }
        const whole = chunksOf(longEntries, clock, count(1_000_000))[0];
        assert.ok(whole !== undefined);
        const limit = count(Math.floor(whole.markup.length / 2) + 40);
        const tail = newestOf(longEntries, clock, limit);
        assert.ok(tail !== null && tail.markup.length <= limit + 1);
        assert.ok(tail.entries.length >= 1 && tail.entries.length < longEntries.length);
        assert.deepEqual(tail.entries, longEntries.slice(longEntries.length - tail.entries.length));
        assert.equal(tail.markup.match(/<turn /g)?.length, tail.entries.length);
        assert.equal(tail.markup.match(/<\/turn>/g)?.length, tail.entries.length);
        assert.ok(tail.markup.includes('answer 5 ') && tail.markup.includes('word '.repeat(39)));

        assert.equal(newestOf([{ role: 'agent', text: parsedText('x'.repeat(5_000)) }], clock, count(10))?.entries.length, 1);
        const older: Entry[] = [{ role: 'user', text: parsedText('earlier question') }, { role: 'agent', text: parsedText('x'.repeat(5_000)) }];
        assert.deepEqual(newestOf(older, clock, count(10))?.entries, older.slice(1));

        assert.deepEqual(clipTurn('agent', parsedText('short')), { text: 'short', clipped: false });
        const clipped = clipTurn('agent', parsedText(`${'a'.repeat(900)}${'b'.repeat(900)}`));
        assert.equal(clipped.clipped, true);
        assert.ok(clipped.text.includes('[…]'));
        assert.deepEqual(clipHead(parsedText('abcdef'), count(3)), { text: 'abc', clipped: true });
        assert.deepEqual(clipHead(parsedText('ab'), count(3)), { text: 'ab', clipped: false });
    });
});
