import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API, DOC_VERSIONS, LONG_POLL, ROUTE } from 'herdr-desktop-mods/tab-recap/contract';
import { matchRoute } from '#src/wire/api/index.ts';
import { API_HOST, API_POLL_DEFAULT_S, API_VERSION } from '#src/adapters/api/constants.ts';
import { GuiPublisher } from '#src/adapters/desktop/publisher.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseDirectory } from '@stateforge-labs/session-ledger';
import { tabId } from '#test/support/ids.ts';
import { instant, type Instant } from '@stateforge-labs/session-ledger';
import { blankRecap } from '@stateforge-labs/session-ledger';
import { type LegacyRecords as Records } from '@stateforge-labs/session-ledger';
import type { TabViewStore } from '#src/ports/tab-views.ts';

const SAMPLE_TAB = 'w1';
const SAMPLE_NEED = 'n1';

const records: Records = {
    readRecap: (tab) => blankRecap(tab),
    lastRunOf: () => null,
    beginRun: () => undefined,
    recordRun: () => undefined,
    failRun: () => undefined,
    advance: () => undefined,
};

const views: TabViewStore = {
    readTab: () => null,
    writeTab: () => undefined,
    tabOf: () => null,
};

test('the desktop contract names the API version, origin, health path and poll wait the host serves', () => {
    assert.equal(API.version, API_VERSION);
    assert.equal(API.origin, `http://${API_HOST}`);
    assert.equal(LONG_POLL.wait, API_POLL_DEFAULT_S);
});

test('every route the desktop client builds is a route of the host, with the method the client sends', () => {
    const tab = `${ROUTE.tabs}${SAMPLE_TAB}/`;
    const calls: readonly (readonly [string, string, string])[] = [
        ['GET', ROUTE.health, 'health'],
        ['GET', ROUTE.events, 'events.list'],
        ['GET', ROUTE.tabs, 'tabs.list'],
        ['GET', tab, 'tabs.get'],
        ['POST', `${tab}${ROUTE.refresh}`, 'tabs.refresh'],
        ['POST', `${tab}${ROUTE.lease}`, 'lease.hold'],
        ['DELETE', `${tab}${ROUTE.lease}`, 'lease.end'],
        ['POST', `${tab}${ROUTE.needs}${SAMPLE_NEED}/${ROUTE.answer}`, 'needs.answer'],
        ['POST', `${tab}${ROUTE.needs}${SAMPLE_NEED}/${ROUTE.reply}`, 'needs.reply'],
        ['POST', ROUTE.compactions, 'compactions.create'],
        ['POST', ROUTE.compactionPreview, 'compactions.preview'],
        ['POST', ROUTE.handoffPreview, 'handoffs.preview'],
        ['GET', ROUTE.settings, 'settings.get'],
        ['PATCH', ROUTE.settings, 'settings.update'],
        ['POST', ROUTE.restart, 'daemon.restart'],
        ['GET', ROUTE.desktopHost, 'hosts.get'],
    ];
    for (const [method, path, id] of calls) {
        const found = matchRoute(method, path);
        assert.equal(found.kind === 'matched' ? found.route.id : found.kind, id, `${method} ${path}`);
    }
});

test('a document the host publishes carries a version the desktop client accepts', () => {
    const dir = must(parseDirectory(mkdtempSync(join(tmpdir(), 'host-d2-'))));
    const publisher = new GuiPublisher({ dir, records, views, now: (): Instant => instant(100), log: (): void => undefined });
    publisher.publish(tabId(SAMPLE_TAB));
    const index: { version: number; tabs: { tab: string }[] } = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'));
    assert.deepEqual(index.tabs.map((row) => row.tab), [SAMPLE_TAB]);
    assert.ok(DOC_VERSIONS.includes(index.version));
});
