import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { instant, must, parseDirectory, textOf, type Instant } from '@stateforge-labs/session-ledger';
import type { Store } from '#src/adapters/db/database.ts';
import { scopedStore } from '#src/adapters/db/scoped-reads.ts';
import { DesktopReads } from '#src/adapters/desktop/expanded.ts';
import { GuiPublisher } from '#src/adapters/desktop/publisher.ts';
import { openCliStore } from '#src/daemon/cli-store.ts';
import { environmentOf } from '#src/daemon/config.ts';
import { configOf } from '#src/daemon/config-of.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { scratchDir } from '#test/db/support.ts';
import { runCli } from '#test/support/cli-in-process.ts';
import { agentKind, paneId, tabId } from '#test/support/ids.ts';
import { messagesFor } from '#src/i18n/index.ts';
import type { SessionShare } from '#src/ports/session-history.ts';
import { PAIR, PAIR_SESSION, factText, laneOfReader, readBy, sourceIn, storeWithClock, type Reader } from './adoption-world.ts';

const NOW = Date.now();

interface Scene {
    readonly dir: string;
    readonly env: Readonly<Record<string, string>>;
}

function viewOf(store: Store, reader: Reader): void {
    store.views.writeTab({ tab: tabId(reader.tab), column: null, lanes: [{ pane: paneId(reader.pane), agent: agentKind('claude'), status: textOf('idle'), title: textOf(reader.tab), cwd: textOf('/w/repo') }], at: instant(NOW - 60_000) });
}

function sceneOf(name: string, scopes: 'on' | 'off', share: SessionShare = 'on'): Scene {
    const dir = scratchDir(name);
    mkdirSync(join(dir, 'config'));
    const store = storeWithClock(join(dir, 'tab-recap.db'), NOW);
    readBy(store, sourceIn(join(dir, 'projects'), PAIR_SESSION), PAIR.tui, { from: 0, to: 500, minute: 10, facts: 5, start: NOW - 7_200_000 });
    viewOf(store, PAIR.tui);
    viewOf(store, PAIR.desk);
    store.scopes.enable();
    store.scopes.attach(tabId(PAIR.tui.tab), [laneOfReader(PAIR.tui, PAIR_SESSION)]);
    store.scopes.attach(tabId(PAIR.desk.tab), [laneOfReader(PAIR.desk, PAIR_SESSION)]);
    store.close();
    return { dir, env: { PATH: process.env['PATH'] ?? '', HOME: dir, HERDR_PLUGIN_CONFIG_DIR: join(dir, 'config'), TAB_RECAP_STATE: dir, TAB_RECAP_GUI_DIR: join(dir, 'gui'), TAB_RECAP_LOCALE: 'en', TAB_RECAP_SESSION_SCOPES: scopes, TAB_RECAP_SESSION_SHARE: share } };
}

const now = (): Instant => instant(NOW);

function documentOf(store: Store, dir: string, tab: string): string {
    const gui = must(parseDirectory(join(dir, 'gui')));
    const reads = new DesktopReads({ store, dir: gui, now, republish: (): void => undefined, mode: 'read-only' });
    const publisher = new GuiPublisher({ dir: gui, records: store.records, views: store.views, now, log: (): void => undefined, reads: reads.read.bind(reads), shared: store.sessionHistory, messages: messagesFor('en'), share: (): SessionShare => 'on' });
    return JSON.stringify(publisher.document(tabId(tab)));
}

function cliStoreOf(scene: Scene): Store {
    const opened = openCliStore(configOf(environmentOf(scene.env), fsPathOf(scene.dir)));
    if (opened.kind !== 'ready') {
        throw new Error(`the reader store is ${opened.kind}`);
    }
    return opened;
}

test('desktop-document and handoff read the composed view', async () => {
    const scene = sceneOf('scoped-cli-on', 'on');
    try {
        const daemon = storeWithClock(join(scene.dir, 'tab-recap.db'), NOW);
        daemon.scopes.enable();
        daemon.scopes.attach(tabId(PAIR.desk.tab), [laneOfReader(PAIR.desk, PAIR_SESSION)]);
        const composed = documentOf(scopedStore(daemon), scene.dir, PAIR.desk.tab);
        daemon.close();
        const reader = cliStoreOf(scene);
        const printed = documentOf(reader, scene.dir, PAIR.desk.tab);
        reader.close();
        assert.ok(composed.includes(factText(PAIR.tui, 10, 0)), 'the daemon composes the adopted set');
        assert.equal(printed, composed, 'the reader store composes the same document');
        const ran = await runCli(['handoff', '--from', PAIR.desk.pane, '--print'], { env: scene.env });
        assert.equal(ran.status, 0, ran.stderr);
        assert.match(ran.stdout, new RegExp(factText(PAIR.tui, 10, 1)), 'the printed handoff lists the scope\'s open facts');
    } finally {
        rmSync(scene.dir, { recursive: true, force: true });
    }
});

for (const [name, scopes, share] of [['the setting off', 'off', 'on'], ['session share off', 'on', 'off']] as const) {
    test(`with ${name} the reader stores read raw, as main`, async () => {
        const scene = sceneOf(`scoped-cli-${scopes}-${share}`, scopes, share);
        try {
            const raw = storeWithClock(join(scene.dir, 'tab-recap.db'), NOW);
            const plain = documentOf(raw, scene.dir, PAIR.desk.tab);
            raw.close();
            const reader = cliStoreOf(scene);
            assert.equal(reader.scopes.active(), 'inert');
            const printed = documentOf(reader, scene.dir, PAIR.desk.tab);
            reader.close();
            assert.equal(printed, plain, 'the reader store reads the raw rows');
            const ran = await runCli(['handoff', '--from', PAIR.desk.pane, '--print'], { env: scene.env });
            assert.equal(ran.status, 1, 'the view holds no recap of its own, as on main');
            assert.match(ran.stderr, /no recap yet/);
            assert.doesNotMatch(ran.stdout, new RegExp(factText(PAIR.tui, 10, 1)));
        } finally {
            rmSync(scene.dir, { recursive: true, force: true });
        }
    });
}
