import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { instant, must, parseDirectory, textOf } from '@stateforge-labs/session-ledger';
import { agentTerminal } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { GuiPublisher } from '#src/adapters/desktop/publisher.ts';
import { PublishingViews } from '#src/adapters/desktop/publishing-views.ts';
import { HcCoreRoster } from '#src/adapters/herdr-core/roster.ts';
import { parseHcEvent, parseHcPayload } from '#src/adapters/herdr-core/sdk-core.ts';
import { decode } from '#src/recap/application/decode.ts';
import { viewOf } from '#src/recap/application/dispatch.ts';
import { emptyBoard } from '#src/recap/domain/board.ts';
import { observe, type Outcome } from '#src/recap/domain/fold.ts';
import type { Board } from '#src/recap/domain/board.ts';
import type { GuiIndex } from '#src/recap/domain/gui-index.ts';
import { guiFileName, parseGuiIndex, parseGuiTab } from '#src/recap/domain/gui-tab.ts';
import { DEFAULT_POLICY } from '#src/recap/domain/policy.ts';
import { memoryStore } from '#test/db/support.ts';
import type { Model } from '#test/gui/support/api.ts';
import { live } from '#test/gui/support/fixture.ts';
import { loadGui } from '#test/gui/support/register.ts';
import { paneId, tabId } from '#test/support/ids.ts';

const UNFILED = 't1';
const APP_TAB = 't1';
const APP_PANE = 't2';
const STANDALONE = tabId('hc:t1');
const FILED = tabId(APP_TAB);
const LABELS = { 'herdr.tab': APP_TAB, 'herdr.space': 'sp1' };
const NOW = instant(1_000);
const noSession = (): null => null;

test('plain hc and app-tab agents get separate recap scopes and desktop rows', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'plain-hc-recap-'));
    const store = memoryStore();
    try {
        const roster = new HcCoreRoster(noSession);
        const unfiled = agentTerminal(UNFILED, 'working', {});
        const filed = agentTerminal(APP_PANE, 'working', LABELS);
        roster.load([must(parseHcPayload(unfiled)), must(parseHcPayload(filed))]);

        const model = await loadGui<Model>('model.js');
        live([{ id: APP_TAB, name: 'App tab', status: 'working' }]);
        const publisher = new GuiPublisher({ dir: must(parseDirectory(dir)), records: store.records, views: store.views, now: (): typeof NOW => NOW, log: (): void => undefined });
        const views = new PublishingViews(store.views, (tab) => { publisher.publish(tab); });
        const publish = (outcome: Outcome): void => {
            for (const intent of outcome.intents) {
                if (intent.kind === 'publish') { views.writeTab(viewOf(outcome.board, intent.tab, NOW)); }
            }
        };
        const reconcile = (board: Board): Outcome => observe(board, {
            kind: 'reconciled', seen: { lanes: roster.lanes(), panes: roster.panes().map((pane) => textOf(pane)), columns: [], widths: new Map() },
        }, NOW, DEFAULT_POLICY);
        const index = (): GuiIndex => must(parseGuiIndex(JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8'))));

        const opened = reconcile(emptyBoard());
        assert.deepEqual([...opened.board.lanes.values()].map((lane) => [lane.pane, lane.tab, lane.workspace]), [
            [UNFILED, STANDALONE, 'hc'], [APP_PANE, FILED, 'sp1'],
        ]);
        publish(opened);
        assert.equal(views.tabOf(paneId(UNFILED)), STANDALONE);
        assert.equal(views.tabOf(paneId(APP_PANE)), FILED);
        assert.deepEqual(model.tabRows([...index()]).map((row) => [row.id, row.lanes.map((lane) => lane.terminal)]), [
            [FILED, [APP_PANE]], [STANDALONE, [UNFILED]],
        ]);
        const doc = must(parseGuiTab(JSON.parse(readFileSync(join(dir, guiFileName(STANDALONE)), 'utf8'))));
        assert.equal(doc.tab, STANDALONE);
        assert.deepEqual(doc.lanes.map((lane) => lane.pane), [UNFILED]);

        const frames = roster.fold(must(parseHcEvent({ seq: 1, type: 'status', terminal: UNFILED, data: { status: { app: 'claude-code', state: 'idle' } } })));
        const [frame] = frames;
        assert.ok(frames.length === 1 && frame !== undefined);
        const status = decode(frame, noSession);
        assert.equal(status.kind, 'status');
        const turned = observe(opened.board, status, NOW, DEFAULT_POLICY);
        assert.deepEqual(turned.intents.flatMap((intent) => intent.kind === 'recap' ? [[intent.tab, intent.cause, intent.lanes.map((lane) => lane.pane)]] : []), [
            [STANDALONE, 'turn-ended', [UNFILED]],
        ]);

        roster.load([must(parseHcPayload({ ...unfiled, labels: LABELS })), must(parseHcPayload(filed))]);
        publish(reconcile(turned.board));
        assert.deepEqual(model.tabRows([...index()]).map((row) => [row.id, row.lanes.map((lane) => lane.terminal)]), [[FILED, [UNFILED, APP_PANE]]]);
    } finally {
        store.close();
        rmSync(dir, { recursive: true, force: true });
    }
});
