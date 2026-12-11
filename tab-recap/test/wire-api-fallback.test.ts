import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { HealthJson } from '#src/wire/api/index.ts';
import { fallbackReason } from '#src/wire/api/index.ts';

const health = (plugin: string, features: HealthJson['features']): HealthJson => ({ isOk: true, version: 1, plugin, pid: 7, startedAt: 1, seq: 0, features });
const NOT_FOUND = { status: 404, error: 'not-found' } as const;

describe('fallbackReason', () => {
    test('no health means no daemon: null', () => {
        assert.equal(fallbackReason(NOT_FOUND, null, 'tabs', '3.21.0'), null);
        assert.equal(fallbackReason(null, null, 'tabs', '3.21.0'), null);
    });

    test('an old health without features is missing-feature', () => {
        assert.equal(fallbackReason(null, { ok: true }, 'tabs', '3.21.0'), 'missing-feature');
    });

    test('a features list without the group is missing-feature', () => {
        assert.equal(fallbackReason(null, health('3.21.0', ['daemon']), 'tabs', '3.21.0'), 'missing-feature');
    });

    test('a plugin older than the client is older-plugin', () => {
        assert.equal(fallbackReason(null, health('3.20.3', ['tabs']), 'tabs', '3.21.0'), 'older-plugin');
        assert.equal(fallbackReason(null, health('3.9.0', ['tabs']), 'tabs', '3.21.0'), 'older-plugin');
    });

    test('a probe with 404 and not-found is not-found', () => {
        assert.equal(fallbackReason(NOT_FOUND, health('3.21.0', ['tabs']), 'tabs', '3.21.0'), 'not-found');
    });

    test('the same plugin or a newer one with the group and no 404 is null', () => {
        assert.equal(fallbackReason(null, health('3.21.0', ['tabs']), 'tabs', '3.21.0'), null);
        assert.equal(fallbackReason(null, health('3.22.0', ['tabs']), 'tabs', '3.21.0'), null);
        assert.equal(fallbackReason({ status: 200, error: null }, health('3.21.0', ['tabs']), 'tabs', '3.21.0'), null);
        assert.equal(fallbackReason({ status: 404, error: 'unknown-tab' }, health('3.21.0', ['tabs']), 'tabs', '3.21.0'), null);
    });
});
