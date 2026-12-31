import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countOf, textOf } from '@stateforge-labs/session-ledger';
import { plain } from '@stateforge-labs/recap-view/unstable/wrap.ts';
import { catalogFor } from '#src/i18n/index.ts';
import { uncheckedAgentKind } from '#src/recap/domain/ids.ts';
import { changes, draftFrom, initial, step, withAvailable } from '#src/recap/application/setup-keys.ts';
import type { Draft, Setup } from '#src/recap/application/setup-keys.ts';
import { setupFooterLine, setupLines } from '#src/recap/render/setup.ts';
import type { ModelLists } from '#src/ports/model-lists.ts';

const ESC = String.fromCodePoint(0x1b);
const models = { claude: textOf('haiku'), codex: textOf('gpt-6-luna'), opencode: textOf(''), antigravity: textOf(''), custom: textOf(''), endpoint: textOf('') };
const lists: ModelLists = {
    claude: ['haiku', 'sonnet', 'opus', 'fable'].map((slug) => ({ slug: textOf(slug), name: textOf(slug) })),
    codex: [{ slug: textOf('gpt-6-luna'), name: textOf('GPT-6-Luna') }, { slug: textOf('gpt-6-sol'), name: textOf('GPT-6-Sol') }],
};
const draftOf = (extra: Partial<Draft> = {}): Draft => ({ ...draftFrom({ backend: 'codex', models }, { locale: undefined, recapLanguage: undefined }), ...extra });
const start = (draft: Draft = draftOf()): Setup => withAvailable(initial(draft, {}, lists), [uncheckedAgentKind('claude'), uncheckedAgentKind('codex')]);

const keys = (state: Setup, pressed: readonly string[]): Setup => pressed.reduce((now, key) => step(now, textOf(key)).state, state);
const screen = (state: Setup): string => setupLines(state, catalogFor('en'), countOf(120), plain).join('\n');
const written = (state: Setup): Record<string, string> => Object.fromEntries(changes(state));
const down = (n: number): string[] => Array.from({ length: n }, () => 'j');

test('the recap model is picked from the list its agent offers, not typed', () => {
    const open = keys(start(), ['l', '\r']);
    assert.equal(open.editing?.kind, 'pick');
    assert.match(screen(open), /codex default/);
    assert.match(screen(open), /gpt-6-sol — GPT-6-Sol/);
    const picked = keys(open, ['j', '\r']);
    assert.deepEqual(written(picked), { TAB_RECAP_MODEL_CODEX: 'gpt-6-sol' });
    assert.equal(keys(open, ['x', 'y']).editing?.kind, 'pick', 'letters do not type into a pick list');
});

test('a job model follows its backend: picking a new backend empties the model, and the list is that backend\'s', () => {
    const backend = keys(start(), ['j', '\r', 'j', 'j', '\r']);
    assert.equal(backend.draft.compact.by, 'claude');
    const model = keys({ ...backend, draft: { ...backend.draft, compact: { ...backend.draft.compact, model: textOf('') } } }, ['l', '\r']);
    assert.match(screen(model), /sonnet/);
    assert.doesNotMatch(screen(model), /gpt-6-sol/);
    const opus = keys(model, ['j', 'j', 'j', '\r']);
    assert.deepEqual(opus.draft.compact, { ...backend.draft.compact, model: 'opus' });
    const moved = keys(start(draftOf({ compact: { by: 'codex', model: textOf('gpt-6-sol'), effort: 'high' } })), ['j', '\r', 'k', 'k', 'k', '\r']);
    assert.deepEqual([moved.draft.compact.by, moved.draft.compact.model], ['recap', '']);
});

test('the compact target picks several kinds with space, and all or focused stand alone', () => {
    const open = keys(start(), [...down(6), '\r']);
    assert.match(screen(open), /\[ \] claude/);
    assert.match(setupFooterLine(open, catalogFor('en'), countOf(120), plain), /space pick/);
    const two = keys(open, ['j', 'j', ' ', 'j', ' ', '\r']);
    assert.equal(two.draft.compactTarget, 'claude,codex');
    assert.match(screen(two), /claude, codex/);
    const alone = keys(two, ['\r', 'j', ' ', '\r']);
    assert.equal(alone.draft.compactTarget, 'all');
});

test('the screen agents pick from the known kinds; a hand-set one stays until the list is confirmed', () => {
    const open = keys(start(draftOf({ screenAgents: textOf('gemini,mystery') })), [...down(4), '\r']);
    assert.match(screen(open), /\[x\] gemini/);
    assert.equal(keys(open, [ESC]).draft.screenAgents, 'gemini,mystery');
    assert.equal(keys(open, ['j', ' ', '\r']).draft.screenAgents, 'gemini,pi');
});

test('the recap language picks a common language, or Other… to type any name', () => {
    const open = keys(start(), [...down(3), '\r']);
    assert.match(screen(open), /same as interface/);
    assert.match(screen(open), /French/);
    const french = keys(open, ['j', 'j', 'j', '\r']);
    assert.equal(french.draft.recapLanguage, 'French');
    const other = keys(open, ['k', '\r']);
    assert.equal(other.editing?.kind, 'text');
    const basque = keys({ ...other, editing: { kind: 'text', buffer: textOf('') } }, ['B', 'a', 's', 'q', 'u', 'e', '\r']);
    assert.equal(basque.draft.recapLanguage, 'Basque');
});

test('the context window picks a size or found at runtime, and a hand-set size shows as Custom', () => {
    const open = keys(start(draftOf({ contextWindow: textOf('300000') })), [...down(9), '\r']);
    assert.match(screen(open), /Custom: 300000/);
    assert.match(screen(open), /found at runtime/);
    assert.equal(keys(open, ['\r']).draft.contextWindow, '300000');
    assert.equal(keys(open, ['j', 'j', 'j', '\r']).draft.contextWindow, '400000');
});
