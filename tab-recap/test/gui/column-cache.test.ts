import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reset, world } from './support/herdr.ts';
import { loadGui } from './support/register.ts';
import { build } from './support/fixture.ts';

const KEY = 'tab-recap.columnCache';

interface Cache {
    cachedColumn: (tab: string, scope?: string) => unknown;
    rememberColumn: (tab: string, snapshot: unknown) => void;
}

interface ColumnModel {
    columnSnapshot: (scope: string, entry: { state: 'ok'; doc: unknown }) => unknown;
}

async function recaps(): Promise<(tab: string, at: number, done: string[], revision?: number) => unknown> {
    const model = await loadGui<ColumnModel>('column-model.js');
    const { doc } = build({ tab: 'tab-one', lanes: [{ pane: 'agent-one', status: 'working' }], facts: [] });
    return (tab, at, done, revision = at): unknown => model.columnSnapshot(tab, {
        state: 'ok', doc: { ...doc, tab, at: revision, recapAt: at, tasks: [
            { id: 'task-one', sections: { goal: '', now: [], needs: [], done, decisions: [], next: [], links: [] } },
        ] },
    });
}

test.beforeEach(reset);

test('two copies merge per scope without replacing newer or fuller cached recaps', async () => {
    const first = await loadGui<Cache>('column-cache.js');
    const second = await loadGui<Cache>('column-cache.js');
    const recap = await recaps();
    first.rememberColumn('tab-one', recap('scope-one', 20, ['First item', 'Second item']));
    second.rememberColumn('tab-two', recap('scope-two', 10, ['Other scope']));
    second.rememberColumn('tab-one', recap('scope-one', 19, ['Stale item'], 100));
    second.rememberColumn('tab-one', recap('scope-one', 20, ['First item'], 21));
    second.rememberColumn('tab-one', recap('scope-one', 30, []));
    second.rememberColumn('tab-one', null);
    const kept = JSON.stringify(first.cachedColumn('tab-one'));
    assert.match(kept, /First item.*Second item/);
    assert.doesNotMatch(kept, /Stale item/);
    assert.match(JSON.stringify(first.cachedColumn('tab-two')), /Other scope/);
    second.rememberColumn('tab-one', recap('scope-one', 21, ['Fresh revision']));
    assert.match(JSON.stringify(first.cachedColumn('tab-one')), /Fresh revision/);
});

test('the persistent cache evicts least recently used scopes and stays within its byte budget', async () => {
    const cache = await loadGui<Cache>('column-cache.js');
    const recap = await recaps();
    for (let i = 1; i <= 12; i += 1) cache.rememberColumn(`tab-${i}`, recap(`scope-${i}`, i, [`Fact ${i}`]));
    assert.ok(cache.cachedColumn('tab-1'));
    cache.rememberColumn('tab-13', recap('scope-13', 13, ['New fact']));
    assert.equal(cache.cachedColumn('tab-2'), null);
    assert.ok(cache.cachedColumn('tab-1'));
    const payload = 'é'.repeat(48_000);
    cache.rememberColumn('large-one', recap('scope-large-one', 30, [payload]));
    cache.rememberColumn('large-two', recap('scope-large-two', 31, [payload]));
    assert.ok(cache.cachedColumn('large-two'));
    assert.equal(cache.cachedColumn('large-one'), null);
    assert.ok(Buffer.byteLength(JSON.stringify(world.shared.get(KEY))) <= 200_000);
});

test('a corrupt cache is ignored and a later good recap can replace it', async () => {
    const cache = await loadGui<Cache>('column-cache.js');
    const recap = await recaps();
    world.shared.set(KEY, { version: 1, entries: [null, { tab: 'tab-one', revision: 10, recap: { tab: 'scope-one', state: 'ok', groups: [null] } }] });
    assert.equal(cache.cachedColumn('tab-one'), null);
    cache.rememberColumn('tab-one', recap('scope-one', 20, ['Readable recap']));
    const stored = JSON.stringify(world.shared.get(KEY));
    assert.match(stored, /Readable recap/);
    assert.doesNotMatch(stored, /"tasks"|"cuts"/);
    world.shared.set(KEY, JSON.parse(stored.replace('"error":null', '"error":{}')));
    assert.equal(cache.cachedColumn('tab-one'), null);
});
