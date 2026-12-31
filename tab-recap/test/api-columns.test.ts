import { test } from 'node:test';
import assert from 'node:assert/strict';
import { instant, causeOf, must, parseText, textOf, unknown } from '@stateforge-labs/session-ledger';
import { makeOpenView } from '#src/daemon/commands/open-view.ts';
import type { CommandDeps } from '#src/daemon/commands/deps.ts';
import { daemonCommands } from '#src/daemon/commands/index.ts';
import { newIdOf, type DaemonCore, type Wired } from '#src/daemon/wired.ts';
import type { ModalHost } from '#src/ports/modal.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import { YES, NO } from '#src/recap/domain/gui-tab-parts.ts';
import { apiWorld, type Listener, type WorldReply } from '#test/support/api-world.ts';
import { parseTabId } from '#src/recap/domain/ids.ts';
import { FAKE_TAB } from './fakes/daemon-commands.ts';

const LISTENERS: readonly Listener[] = ['tcp', 'socket'];

const field = (value: unknown, key: string): unknown => (typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined);
const codeOf = (reply: WorldReply): unknown => field(reply.json(), 'code');

test('toggle one tab, toggle all, and an unknown tab answer the same on both listeners', async () => {
    const world = await apiWorld();
    try {
        world.commands.answer('toggleColumn', async (target) => (target === 'tab-9' ? { kind: 'refused', reason: 'unknown-tab', detail: null } : { kind: 'ok', value: { tab: target === 'all' ? null : target, isColumnHidden: target === 'all' ? NO : YES, text: must(parseText(target === 'all' ? 'columns shown' : 'column hidden')) } }));
        for (const listener of LISTENERS) {
            const one = await world.call(listener, 'POST', '/api/v1/tabs/tab-1/_/toggle-column/');
            assert.equal(one.status, 200, listener);
            assert.deepEqual(one.json(), { tab: 'tab-1', isColumnHidden: true, text: 'column hidden' });
            const all = await world.call(listener, 'POST', '/api/v1/tabs/_/toggle-column/');
            assert.equal(all.status, 200, listener);
            assert.deepEqual(all.json(), { tab: null, isColumnHidden: false, text: 'columns shown' });
            const missing = await world.call(listener, 'POST', '/api/v1/tabs/tab-9/_/toggle-column/');
            assert.equal(missing.status, 404, listener);
            assert.equal(codeOf(missing), 404002);
        }
        assert.deepEqual(world.commands.callsOf('toggleColumn').map((call) => call.args), [['tab-1'], ['all'], ['tab-9'], ['tab-1'], ['all'], ['tab-9']]);
    } finally {
        await world.close();
    }
});

test('open-view answers 202 with the tab, and 404 for an unknown tab, on both listeners', async () => {
    const world = await apiWorld();
    try {
        world.commands.answer('openView', async (tab) => (tab === 'tab-9' ? { kind: 'refused', reason: 'unknown-tab', detail: null } : { kind: 'ok', value: { tab, isOpened: YES } }));
        for (const listener of LISTENERS) {
            const opened = await world.call(listener, 'POST', `/api/v1/tabs/${FAKE_TAB}/_/open-view/`);
            assert.equal(opened.status, 202, listener);
            assert.deepEqual(opened.json(), { tab: FAKE_TAB, isOpened: true });
            const missing = await world.call(listener, 'POST', '/api/v1/tabs/tab-9/_/open-view/');
            assert.equal(missing.status, 404, listener);
            assert.equal(codeOf(missing), 404002);
        }
    } finally {
        await world.close();
    }
});

test('a command that could not run answers 503 unavailable, and health lists tabs and columns', async () => {
    const world = await apiWorld();
    try {
        world.commands.answer('openView', async () => ({ kind: 'unknown', why: { why: 'unreachable', detail: textOf('herdr') } } as never));
        const lost = await world.call('tcp', 'POST', '/api/v1/tabs/tab-1/_/open-view/');
        assert.equal(lost.status, 503);
        const health = await world.call('tcp', 'GET', '/api/v1/health/');
        const features = field(health.json(), 'features');
        assert.ok(Array.isArray(features) && features.includes('tabs') && features.includes('columns'));
    } finally {
        await world.close();
    }
});

const wiredOf = (known: readonly string[], scoped: readonly string[]): CommandDeps => ({
    wired: () => ({ store: { views: { readTab: (tab: string) => (known.includes(tab) ? {} : null) }, scopes: { viewsOf: (scope: string) => (scoped.includes(scope) ? [{}] : []) } }, router: { current: emptyBoard() } }) as unknown as Wired,
} as unknown as CommandDeps);

test('open-view shows the popup for a known tab or a scope with a view, refuses the rest, and passes a refusal of herdr on', async () => {
    const shown: string[] = [];
    const modal: ModalHost = { show: async (tab) => { shown.push(tab); return { kind: 'done' }; }, setup: async () => ({ kind: 'opened' }) };
    const open = makeOpenView(wiredOf(['tab-1'], ['ss:claude:s1']), modal);
    assert.deepEqual(await open(must(parseTabId('tab-9'))), { kind: 'refused', reason: 'unknown-tab', detail: null });
    assert.equal((await makeOpenView(wiredOf(['tab-1'], []), modal)(must(parseTabId('tab-1')))).kind, 'ok');
    assert.equal((await open(must(parseTabId('ss:claude:s1')))).kind, 'ok');
    assert.deepEqual(shown, ['tab-1', 'ss:claude:s1']);
    const failing: ModalHost = { ...modal, show: async () => unknown({ why: 'unreachable', detail: causeOf(textOf('herdr')) }) };
    assert.equal((await makeOpenView(wiredOf(['tab-1'], []), failing)(must(parseTabId('tab-1')))).kind, 'unknown');
});

test('toggleColumn accepts a session scope that has a view and refuses an unknown one', async () => {
    const pushed: unknown[] = [];
    const wired = { store: { views: { readTab: (): null => null }, scopes: { viewsOf: (scope: string) => (scope === 'ss:claude:s1' ? [{}] : []) } }, router: { current: emptyBoard(), pushTo: (_host: string, observation: unknown): void => { pushed.push(observation); } } } as unknown as Wired;
    const port = daemonCommands({ wired: () => wired, daemon: {} as unknown as DaemonCore, bus: { publish: (): void => undefined } as never, newId: newIdOf, now: () => instant(1), log: (): void => undefined });
    const scoped = await port.toggleColumn(must(parseTabId('ss:claude:s1')));
    assert.equal(scoped.kind, 'ok');
    assert.equal(pushed.length, 1);
    assert.deepEqual(await port.toggleColumn(must(parseTabId('ss:claude:s9'))), { kind: 'refused', reason: 'unknown-tab', detail: null });
    assert.equal(pushed.length, 1);
});
