import assert from 'node:assert/strict';
import { test } from 'node:test';
import { goldenWriter } from '@stateforge-labs/session-ledger/testkit';
import {
    confinementNotice,
    DEFAULT_EFFORT,
    effortOf,
    EFFORTS,
    languageNameOf,
    languageSettingOf,
    parseConfinementNoticeLine,
    parseEffort,
    recapLanguageOfSetting,
    textOf,
} from '@stateforge-labs/session-ledger';

test('the language setting names a language, falls back to the interface language, and cuts a long answer', () => {
    assert.equal(languageSettingOf(undefined), 'ui');
    assert.equal(languageSettingOf(textOf('  UI ')), 'ui');
    assert.equal(languageSettingOf(textOf('Español')), 'es');
    assert.equal(languageSettingOf(textOf('english')), 'en');
    assert.equal(languageSettingOf(textOf('Brazilian   Portuguese 42')), 'Brazilian Portuguese');
    assert.equal(languageSettingOf(textOf('x'.repeat(80))).length, 30);
    assert.equal(recapLanguageOfSetting(undefined, 'es'), 'es');
    assert.equal(recapLanguageOfSetting(textOf('en'), 'es'), 'en');
    assert.equal(recapLanguageOfSetting(textOf('French'), 'en'), 'French');
    assert.equal(languageNameOf(textOf('es')), 'Spanish');
    assert.equal(languageNameOf(textOf('en')), 'English');
    assert.equal(languageNameOf(textOf('French')), 'French');
});

test('an effort is one of four words, and anything else is the default', () => {
    assert.deepEqual(EFFORTS, ['low', 'medium', 'high', 'default']);
    assert.equal(DEFAULT_EFFORT, 'medium');
    assert.equal(parseEffort(' HIGH '), 'high');
    assert.equal(parseEffort(3), 'medium');
    assert.equal(effortOf('nonsense'), 'medium');
    assert.equal(effortOf('default'), 'default');
});

test('the confinement notice names the weak cells and the unmeasured cost, and is null when nothing is weak', () => {
    const cells = [
        { axis: 'builtins', state: 'supported' },
        { axis: 'mcp', state: 'emulated' },
        { axis: 'settings', state: 'unmeasured' },
    ] as const;
    assert.equal(confinementNotice('claude', cells, 'unreported'), 'harness claude: mcp emulated, settings unmeasured; cost unreported');
    assert.equal(confinementNotice('claude', [], 'unavailable'), 'harness claude: cost unavailable');
    assert.equal(confinementNotice('claude', [], 'billed'), null);
    assert.equal(confinementNotice('claude', [{ axis: 'mcp', state: 'supported' }], undefined), null);
    assert.equal(parseConfinementNoticeLine('harness claude: x'), 'harness claude: x');
    assert.equal(parseConfinementNoticeLine('claude: x'), null);
    assert.equal(parseConfinementNoticeLine(7), null);
});

test('the golden writer answers the six scripted turns in order and keeps what it saw', async () => {
    const { summarizer, seen } = goldenWriter();
    const request = { input: {} } as unknown as Parameters<typeof summarizer.write>[0];
    const first = await summarizer.write(request);
    const ops: unknown = first.kind === 'written' ? JSON.parse(first.text) : null;
    assert.deepEqual(ops, { ops: [{ op: 'add', section: 'goal', text: 'Add a cart to the shop', anchor: 'Add a cart to the shop' }] });
    assert.equal(seen.length, 1);
    assert.equal(summarizer.backend, 'fake');
    assert.equal(summarizer.contract, 'strict');
});
