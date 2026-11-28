import { test } from 'node:test';
import { instant } from '@stateforge-labs/session-ledger';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { must } from '@stateforge-labs/session-ledger';
import type { FactId } from '@stateforge-labs/session-ledger';
import { countOf, parseCount } from '@stateforge-labs/session-ledger';
import type { HandoffEntry } from '@stateforge-labs/session-ledger';
import { FORBIDDEN_PATTERNS } from '#src/recap/domain/forbidden-words.ts';
import { vetHandoffText } from '@stateforge-labs/session-ledger';
import type { HandoffFit } from '#src/recap/render/handoff-budget.ts';
import { freshnessTextOf } from '#src/recap/render/freshness.ts';
import type { HandoffParts } from '#src/recap/render/handoff-markdown.ts';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const SCANNED = ['bin', 'docs', 'src', 'test'];
const BRAND_MODULES = {
    HandoffText: null,
    FreshnessBlock: 'src/recap/render/freshness.ts',
    WorksiteBlock: 'src/recap/render/worksite.ts',
} as const;

type BrandName = keyof typeof BRAND_MODULES;

const typeScriptFilesUnder = (dir: string): readonly string[] =>
    readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.ts'))
        .map((file) => join(dir, file));

const castsOf = (brand: BrandName): readonly RegExp[] => [new RegExp(`\\bas\\s+${brand}\\b`, 'u'), new RegExp(`Brand<string,\\s*'${brand}'>`, 'u')];

for (const brand of Object.keys(BRAND_MODULES) as BrandName[]) {
    test(`only the ${brand} module makes the ${brand} brand`, () => {
        const casting = SCANNED.flatMap(typeScriptFilesUnder).filter((file) => {
            const source = readFileSync(join(ROOT, file), 'utf8');
            return castsOf(brand).some((pattern) => pattern.test(source));
        });
        const owner = BRAND_MODULES[brand];
        assert.deepEqual(casting, owner === null ? [] : [owner]);
    });
}

const rawEntry = (text: string, reason: string): HandoffEntry => ({
    id: 'x' as FactId,
    firstAt: instant(0),
    lastAt: instant(0),
    // @ts-expect-error
    text,
    // @ts-expect-error
    reason,
});

const rawParts = (note: string, freshness: string, worksite: string): HandoffParts => ({
    reference: { kind: 'dry-run' },
    // @ts-expect-error
    note,
    // @ts-expect-error
    freshnessText: freshness,
    // @ts-expect-error
    worksiteText: worksite,
    groups: [],
    omitted: {
        done: must(parseCount(0)),
        links: must(parseCount(0)),
        closed: must(parseCount(0)),
        now: must(parseCount(0)),
        next: must(parseCount(0)),
        withheld: must(parseCount(0)),
    },
});

const rawFit = (note: string): HandoffFit => ({
    reference: { kind: 'dry-run' },
    // @ts-expect-error
    note,
    freshnessText: freshnessTextOf({ lastRun: { at: instant(0), cause: 'imported' }, status: 'idle', newerPrompts: { kind: 'none' }, refresh: 'not-requested' }),
    worksiteText: null,
    groups: [],
    withheld: countOf(0),
});

const rawForbidden = (raw: string): boolean =>
    // @ts-expect-error
    (vetHandoffText(raw, FORBIDDEN_PATTERNS).kind === 'err');

test('raw text is not accepted where sanitized text or a renderer block is required', () => {
    assert.equal(rawEntry('plain', 'why').text, 'plain');
    assert.equal(rawEntry('plain', 'why').reason, 'why');
    assert.equal(rawFit('plain').note, 'plain');
    assert.equal(rawParts('plain', 'last run', 'worksite').note, 'plain');
    assert.equal(rawParts('plain', 'last run', 'worksite').freshnessText, 'last run');
    assert.equal(rawParts('plain', 'last run', 'worksite').worksiteText, 'worksite');
    assert.equal(rawForbidden('plugin'), true);
});
