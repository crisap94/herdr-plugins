import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRegistry, defineExchange, exchangeName, exchangeVersion, ownerTable, requestPrefix } from '@stateforge-labs/herdr-sdk/pane-tokens';
import { REGISTERED_KINDS, must } from '@stateforge-labs/session-ledger';
import { compact } from '#src/protocol/exchanges/compact.ts';
import { EXCHANGES } from '#src/protocol/exchanges/index.ts';
import { KINDS_VERSION } from '#src/protocol/kinds.ts';
import { CAPABILITY_TOKEN } from '#src/protocol/owner.ts';
import { COMPACT_TOKEN, OWNED_TOKENS, PANE_WRITABLE, WORKSPACE_WRITABLE } from '#src/recap/domain/lane-tokens.ts';
import { ANSWER_TOKENS, REGISTRY } from '#src/recap/domain/token-registry.ts';
import { MANIFEST_PATH, driftOf, manifestEntries, manifestText } from '../bin/protocol-manifest.ts';
import { capabilityValue, handoffLike } from './fakes/protocol-exchanges.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('protocol manifest and published kinds', () => {
    const PUBLISHED_KINDS: Readonly<Record<number, readonly string[]>> = {
        1: ['claude', 'codex', 'opencode', 'hermes'],
        2: ['claude', 'codex', 'opencode'],
    3: ['claude', 'codex', 'opencode', 'antigravity'],
    };
    const kindsVector = JSON.parse(readFileSync(join(ROOT, 'protocol', 'vectors', 'kinds.json'), 'utf8')) as { readonly version: number; readonly kinds: readonly string[] };

    test('MANIFEST matches regeneration and covers only src/protocol and protocol/vectors', () => {
        const committed = readFileSync(join(ROOT, MANIFEST_PATH), 'utf8');
        assert.deepEqual(driftOf(committed, manifestText(manifestEntries(ROOT))), [], 'files whose entry in MANIFEST is missing or differs');
        const paths = manifestEntries(ROOT).map((entry) => entry.path);
        assert.ok(paths.includes('protocol/vectors/compact.json'));
        assert.ok(paths.includes('protocol/vectors/kinds.json'));
        assert.ok(paths.includes('src/protocol/exchanges/compact.ts'));
        assert.deepEqual(paths.filter((path) => !path.startsWith('src/protocol/') && !path.startsWith('protocol/vectors/')), []);
    });

    test('kinds vector and KINDS_VERSION match the released registered kinds', () => {
        assert.deepEqual(kindsVector.kinds, Object.keys(REGISTERED_KINDS));
        assert.equal(kindsVector.version, KINDS_VERSION);
        assert.deepEqual(Object.keys(REGISTERED_KINDS), PUBLISHED_KINDS[KINDS_VERSION]);
    });
});

const compactOnly = (setting: string): boolean => setting === 'TAB_RECAP_HERDR_EVENTS';

function sourcesUnder(dir: string): readonly string[] {
    return readdirSync(dir).toSorted().flatMap((entry) => {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
            return sourcesUnder(path);
        }
        return entry.endsWith('.ts') ? [path] : [];
    });
}

describe('protocol exchanges and owner derivation', () => {

    test('capabilities, compact names, owner tables, token cap, and new exchange descriptor derivation hold', () => {
        assert.deepEqual(capabilityValue(EXCHANGES, must(exchangeVersion(1)), compactOnly), { kind: 'ok', value: 'compact1,kinds1' });
        assert.equal(compact.requestPrefix, 'compact-req-');
        assert.equal(COMPACT_TOKEN, 'tab-recap-compact');
        assert.deepEqual(ANSWER_TOKENS, ['tab-recap-compact', 'tab-recap-handoff']);
        assert.deepEqual(OWNED_TOKENS, ['tab-recap-api', 'tab-recap-share', 'tab-recap-recap', 'tab-recap-needs', 'tab-recap-compact', 'tab-recap-handoff', 'tab-recap-x']);
        assert.deepEqual([...PANE_WRITABLE].toSorted(), [
            'tab-recap-api', 'tab-recap-compact', 'tab-recap-event', 'tab-recap-handoff', 'tab-recap-needs', 'tab-recap-recap', 'tab-recap-share', 'tab-recap-x', 'typing-tab-recap',
        ]);
        assert.deepEqual(WORKSPACE_WRITABLE, ['tab-recap-event']);
        assert.ok(REGISTRY.ownNames.length <= 10, `${REGISTRY.ownNames.length} names`);

        const ticket = defineExchange({ ...handoffLike, name: must(exchangeName('ticket')), requestPrefix: must(requestPrefix('ticket-req-')) });
        const owners = ownerTable(must(buildRegistry([...EXCHANGES, ticket], [CAPABILITY_TOKEN])));
        assert.ok(owners.writable.some((name) => name === 'tab-recap-ticket'));
        assert.ok(owners.readPrefixes.includes(must(requestPrefix('ticket-req-'))));
    });
});

describe('protocol purity', () => {
    const PROTOCOL_DIR = join(ROOT, 'src', 'protocol');
    const IMPURE: readonly (readonly [string, RegExp])[] = [
        ['Date', /\bDate\b/],
        ['Math.random', /\bMath\.random\b/],
        ['performance', /\bperformance\b/],
        ['setTimeout', /\bsetTimeout\b/],
        ['process.', /\bprocess\./],
        ['crypto', /\bcrypto\b/],
    ];

    function impurityIn(root: string): readonly { readonly file: string; readonly token: string }[] {
        return sourcesUnder(root).flatMap((path) => {
            const text = readFileSync(path, 'utf8');
            return IMPURE.filter(([, pattern]) => pattern.test(text)).map(([token]) => ({ file: relative(root, path), token }));
        });
    }

    test('src/protocol is pure and the purity scan detects whole-word banned tokens only', () => {
        assert.deepEqual(impurityIn(PROTOCOL_DIR), []);
        const dirty = mkdtempSync(join(tmpdir(), 'protocol-pure-'));
        const clean = mkdtempSync(join(tmpdir(), 'protocol-pure-'));
        try {
            mkdirSync(join(dirty, 'nested'));
            writeFileSync(join(dirty, 'nested', 'clock.ts'), 'export const now = (): number => Date.now();\n');
            writeFileSync(join(dirty, 'random.ts'), 'export const pick = (): number => Math.random();\n');
            writeFileSync(join(dirty, 'clean.ts'), 'export const stamp = 1;\n');
            assert.deepEqual(impurityIn(dirty), [{ file: join('nested', 'clock.ts'), token: 'Date' }, { file: 'random.ts', token: 'Math.random' }]);
            writeFileSync(join(clean, 'names.ts'), 'export const updateDate = 1;\nexport const performanceBudget = 2;\n');
            assert.deepEqual(impurityIn(clean), []);
        } finally {
            rmSync(dirty, { recursive: true, force: true });
            rmSync(clean, { recursive: true, force: true });
        }
    });
});
