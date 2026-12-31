import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDuration, parseTokens } from '@stateforge-labs/recap-view';
import { plain } from '@stateforge-labs/recap-view/unstable/wrap.ts';
import { UNREAD, blankRecap, contextOf, countOf, duration, hintFor, instant, must, sizeOf, textOf, tokensOf, type ContextObserved as Observed, type ContextUse } from '@stateforge-labs/session-ledger';
import { windowOfAgent } from '#src/adapters/capability/context-window.ts';
import { OpencodeTranscripts } from '#src/adapters/transcripts/opencode/transcripts.ts';
import { en } from '#src/i18n/en.ts';
import type { CompactionRow } from '#src/ports/compaction-records.ts';
import { NotAReasonError, QUEUES, needsIdle } from '#src/recap/domain/compaction-plan.ts';
import { parseCompactionId } from '#src/recap/domain/ids.ts';
import { maybe } from '#src/view-model/column.ts';
import { clockOf, figuresOf } from '#src/view-model/compaction-stage.ts';
import { present, presentBar } from '#src/view-model/present.ts';
import { wordingOf } from '#src/view-model/wording.ts';
import { kindOf } from '#test/fakes/agent-kind.ts';
import { opencodeFixture } from '#test/opencode-fixture.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { viewRecord } from '#test/support/tab-view-records.ts';
import { codexMarks, extractClaude, extractCodex, fsPathOf, sourcePathOf } from './fakes/transcript-lines.ts';

const makeUse = (tokens: number): ContextUse => ({ tokens: countOf(tokens), window: countOf(200_000), source: 'agent' });
const context = (observed: Observed, kind: string, setting: number | null, catalogued: number | null): ContextUse | null =>
    contextOf(
        { observed, setting: setting === null ? null : countOf(setting) },
        windowOfAgent(kindOf(kind), { windowOf: () => (catalogued === null ? null : countOf(catalogued)) }),
    );
const said = (tokensBefore: number | null, tokensAfter: number | null, tookMs: number | null): object =>
    figuresOf({ tokensBefore: maybe(tokensBefore, parseTokens), tokensAfter: maybe(tokensAfter, parseTokens), tookMs: maybe(tookMs, parseDuration) }, wordingOf(en));
const linesOf = (name: string): string[] => readFileSync(join(import.meta.dirname, 'fixtures', name), 'utf8').split('\n').filter((line) => line !== '');
const boundary = (metadata: object | undefined): string =>
    JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-10-07T16:38:09.490Z', ...(metadata === undefined ? {} : { compactMetadata: metadata }) });
const countRow = (total: number): string =>
    JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: total } } } });

describe('compaction plans and context window sizing', () => {

    test('a kind that needs the lane idle must say why; one that queues says nothing', () => {
        assert.throws(() => needsIdle(textOf('')), NotAReasonError);
        assert.throws(() => needsIdle(textOf('   ')), NotAReasonError);
        assert.deepEqual(needsIdle(textOf(' not measured ')), { kind: 'needs-idle', reason: 'not measured' });
        assert.deepEqual(QUEUES, { kind: 'queues' });
    });

    test('observed use raises a too-small window unless pinned, sizes read as words, and hints follow threshold', () => {
        const small: Observed = { tokens: countOf(250_000), peak: countOf(0), window: null, model: textOf('claude-opus-4-5') };
        assert.deepEqual(context(small, 'claude', null, 200_000), { tokens: 250_000, window: 1_000_000, source: 'observed' });
        assert.deepEqual(context({ ...small, tokens: countOf(30_000), peak: countOf(554_888) }, 'claude', null, null), { tokens: 30_000, window: 1_000_000, source: 'observed' });
        assert.equal(context(small, 'claude', 200_000, null)?.window, 200_000);
        assert.equal(context({ ...small, tokens: countOf(2_500_000) }, 'claude', null, 200_000)?.window, 2_500_000);
        assert.deepEqual([200_000, 258_400, 1_000_000, 1_500_000].map((size) => sizeOf(countOf(size))), ['200k', '258k', '1M', '1.5M']);
        assert.equal(hintFor(makeUse(90_000), countOf(40)), 45);
        assert.equal(hintFor(makeUse(79_000), countOf(40)), null);
        assert.equal(hintFor(makeUse(80_000), countOf(40)), 40);
        assert.equal(hintFor(makeUse(190_000), null), null);
        assert.equal(hintFor(null, countOf(40)), null);
    });
});

describe('compaction stage presentation', () => {
    const base: CompactionRow = {
        id: must(parseCompactionId('cmp_x')), tab: tabId('w1:t1'), pane: paneId('w1:p1'), agent: agentKind('claude'), stage: 'compacting',
        brief: 'written', writer: textOf('codex · gpt-6-luna · high'), templateWhy: null, startedAt: instant(0), stageAt: instant(0),
        finishedAt: null, tokensBefore: null, tokensAfter: null, took: null, retry: 'first-try', queue: 'direct', why: null, origin: 'operator',
    };

    test('the stage replaces the hint, newest compaction speaks on the bar, and figures/clock format cleanly', () => {
        const tab = viewRecord({ tab: 'w1:t1', column: 'w1:p9', at: 0, lanes: [{ pane: 'w1:p1', agent: 'claude', status: 'idle', title: 'Victoria', cwd: null, context: { tokens: countOf(600_000), window: countOf(1_000_000), source: 'catalogue' as const } }] });
        const view = { tab, recap: blankRecap(tabId('w1:t1')), notes: new Map(), warnings: [], now: 0, messages: en, compactHint: 40, style: plain };
        assert.match(present(view, 44, () => null).join('\n'), /compact\? 60% of 1M/);
        const shown = present({ ...view, compactions: [base] }, 44, () => null).join('\n');
        assert.ok(shown.includes('◐ compacting… 0:00') && !shown.includes('compact?'), 'they never stand together');
        assert.ok(!presentBar(view, 46).join('').includes('compacting'));
        assert.match(presentBar({ ...view, compactions: [base] }, 46).join(''), /compacting claude/);

        const twoLaneTab = viewRecord({ tab: 'w1:t1', column: 'w1:p9', at: 0, lanes: [{ pane: 'w1:p1', agent: 'claude', status: 'idle', title: null, cwd: null }, { pane: 'w1:p2', agent: 'codex', status: 'idle', title: null, cwd: null }] });
        const older = { ...base, startedAt: instant(1), stage: 'compacted' as const, finishedAt: instant(5) };
        const newer = { ...base, pane: paneId('w1:p2'), agent: agentKind('codex'), startedAt: instant(9), stageAt: instant(9000) };
        assert.match(presentBar({ tab: twoLaneTab, recap: blankRecap(tabId('w1:t1')), notes: new Map(), warnings: [], now: 12_000, messages: en, compactions: [older, newer], style: plain }, 60).join(''), /◐ compacting codex… 0:03/);

        assert.deepEqual([812, 1000, 3057, 39_532, 100_000, 554_888, 1_000_000, 1_250_000].map((size) => tokensOf(countOf(size))), ['812', '1k', '3.1k', '39.5k', '100k', '554.9k', '1M', '1.3M']);
        assert.deepEqual(said(39_532, 3057, 15_588), { pair: '39.5k → 3.1k', tokens: '39.5k → 3.1k tokens', took: '16 s' });
        assert.deepEqual(said(39_532, null, null), { pair: '', tokens: '', took: '' });
        assert.deepEqual(said(null, 3057, 59_400), { pair: '', tokens: '', took: '59 s' });
        assert.deepEqual([clockOf(0, 8000), clockOf(0, 12_000), clockOf(1000, 61_000), clockOf(5000, 1000)], ['0:08', '0:12', '1:00', '0:00']);
    });
});

describe('compaction marks across claude, codex and opencode', () => {
    test('claude compact_boundary metadata, triggers, and missing/invalid numbers', () => {
        assert.deepEqual(extractClaude(linesOf('claude-compact-boundary.jsonl')).marks, [{ kind: 'compacted', at: Date.parse('2026-10-07T16:38:09.490Z'), tokensBefore: countOf(39532), tokensAfter: countOf(3057), tookMs: duration(15588), trigger: 'manual' }]);
        assert.deepEqual(extractClaude([boundary({ trigger: 'auto' }), boundary({ trigger: 'scheduled' })]).marks?.map((mark) => mark.trigger), ['auto', undefined]);
        assert.deepEqual(extractClaude([boundary(undefined)]).marks, [{ kind: 'compacted', at: Date.parse('2026-10-07T16:38:09.490Z') }]);
        assert.deepEqual(extractClaude([boundary({ preTokens: 'many', postTokens: -1, durationMs: 4000 })]).marks?.map((mark) => [mark.tokensBefore, mark.tokensAfter, mark.tookMs]), [[undefined, undefined, 4000]]);
    });

    test('codex compacted marks pair surrounding token_count rows and handle missing counts', () => {
        const [mark] = extractCodex(linesOf('codex-compacted.jsonl')).marks ?? [];
        assert.deepEqual(mark, { kind: 'compacted', at: Date.parse('2026-10-06T13:09:05.181Z'), tokensBefore: countOf(17133), tokensAfter: countOf(4617) });
        const compacted = JSON.stringify({ timestamp: '2026-10-06T13:09:05.181Z', type: 'compacted', payload: {} });
        assert.deepEqual(codexMarks([compacted]).map((each) => [each.tokensBefore, each.tokensAfter]), [[undefined, undefined]]);
        assert.deepEqual(codexMarks([countRow(900), compacted, countRow(100), countRow(500), compacted, countRow(200)]).map((each) => [each.tokensBefore, each.tokensAfter]), [[900, 100], [500, 200]]);
        assert.deepEqual(codexMarks(['not json', countRow(0), compacted]).map((each) => each.tokensBefore), [undefined]);
    });

    test('opencode compaction answer records tokens and elapsed duration; plain answer records none', async () => {
        const dir = mkdtempSync(join(tmpdir(), 'recap-marks-'));
        try {
            const fixture = opencodeFixture(dir);
            const created = 1_790_000_009_000;
            fixture.add({ id: 'm1', session: 'ses_new', role: 'assistant', updated: 100, data: { time: { created: 1 } }, parts: [{ type: 'text', text: 'hello' }] });
            fixture.add({ id: 'm2', session: 'ses_new', role: 'assistant', updated: 120, data: { 'summary': true, mode: 'compaction', time: { created, completed: created + 7000 }, tokens: { input: 900, output: 80, cache: { read: 100, write: 20 } } }, parts: [{ type: 'text', text: '## Goal\nRename.' }] });
            fixture.close();
            const chunk = await new OpencodeTranscripts(fsPathOf(fixture.db)).read(sourcePathOf(`${fixture.db}#ses_new`), UNREAD, countOf(1 << 20));
            assert.ok(chunk.kind === 'chunk');
            assert.deepEqual(chunk.marks, [{ kind: 'compacted', at: created, tokensBefore: countOf(1020), tookMs: duration(7000) }]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
