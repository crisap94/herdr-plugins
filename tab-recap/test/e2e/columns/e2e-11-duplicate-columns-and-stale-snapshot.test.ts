import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { scratch } from '@stateforge-labs/workplaces-git/testkit';
import { herdrGate, type HerdrGate } from '../support/herdr-gate.ts';
import { columnsWorld, COLUMN_PANE, MUTATING, type Cells, type ColumnsWorld, type PaneSpec, type TabSpec } from '../support/columns-world.ts';

interface Targeted {
    readonly pane_id: string;
}

const cells = (x: number, y: number, width: number, height: number): Cells => ({ x, y, width, height });

const WIDE = cells(0, 0, 189, 54);
const WAIT = 15_000;

const agentOf = (id: string, tab: string, rect: Cells): PaneSpec => ({ id, agent: 'claude', tab, rect });
const columnOf = (id: string, tab: string, rect: Cells): PaneSpec => ({ id, title: 'tab-recap', label: 'Recap', tab, rect });

const closed = (world: ColumnsWorld): readonly string[] => world.requests('pane.close').map((request) => (request.params as Targeted).pane_id);
const opens = (world: ColumnsWorld): number => world.requests('plugin.pane.open').length;
const snapshots = (world: ColumnsWorld): number => world.requests('session.snapshot').length;

const nap = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

async function reconciled(world: ColumnsWorld, times: number): Promise<void> {
    for (let round = 0; round < times; round += 1) {
        const seen = snapshots(world);
        world.world.herdr.push({ event: 'layout_updated', data: { type: 'layout_updated', tab_id: 'w1:t1' } });
        const deadline = Date.now() + WAIT;
        while (snapshots(world) <= seen) {
            assert.ok(Date.now() < deadline, 'the daemon never read another snapshot after the layout changed');
            await nap(25);
        }
    }
}

describe('herdr reports two recap columns in one tab', () => {
    let world: ColumnsWorld;
    const duplicated: TabSpec = {
        area: WIDE,
        panes: [agentOf('w1:p1', 'w1:t1', cells(0, 0, 94, 54)), columnOf('w1:p5', 'w1:t1', cells(95, 0, 47, 54)), columnOf('w1:p6', 'w1:t1', cells(143, 0, 46, 54))],
        splits: [{ direction: 'right', ratio: 0.5, rect: WIDE }, { direction: 'right', ratio: 0.5, rect: cells(95, 0, 94, 54) }],
    };
    const single: TabSpec = {
        tab: 'w1:t2',
        area: WIDE,
        panes: [agentOf('w1:p2', 'w1:t2', cells(0, 0, 140, 54)), columnOf('w1:p7', 'w1:t2', cells(141, 0, 48, 54))],
        splits: [{ direction: 'right', ratio: 0.74, rect: WIDE }],
    };

    before(async () => {
        world = await columnsWorld();
        world.show(duplicated, single);
        await world.started();
        await world.awaitRequest('pane.close');
        await reconciled(world, 2);
    });

    after(async () => {
        await world.close();
    });

    test('the extra column is closed and the first one stays', { timeout: 30_000 }, () => {
        assert.deepEqual(closed(world), ['w1:p6']);
    });

    test('no column is opened for a tab that already has one, and the agent panes are not touched', { timeout: 30_000 }, () => {
        assert.equal(opens(world), 0);
        assert.deepEqual(world.world.herdr.receivedMethods().filter((method) => MUTATING.includes(method) && method !== 'pane.close'), []);
    });

    test('a tab with a single column is left alone', { timeout: 30_000 }, () => {
        assert.equal(closed(world).includes('w1:p7'), false);
        assert.equal(world.world.log().includes('tab w1:t2: column opened'), false);
    });
});

describe('herdr answers with an old snapshot right after the daemon opened a column', () => {
    let world: ColumnsWorld;
    let gate: HerdrGate;
    let fixture: ReturnType<typeof scratch>;
    const opened: TabSpec = {
        area: WIDE,
        panes: [agentOf('w1:p1', 'w1:t1', cells(0, 0, 189, 54))],
        splits: [],
    };
    const afterOpen: TabSpec = {
        area: WIDE,
        panes: [agentOf('w1:p1', 'w1:t1', cells(0, 0, 140, 54)), { id: COLUMN_PANE, title: 'tab-recap', label: 'Recap', rect: cells(141, 0, 48, 54) }],
        splits: [{ direction: 'right', ratio: 0.74, rect: WIDE }],
    };

    before(async () => {
        fixture = scratch('tab-recap-e2e-gate-');
        const path = join(fixture.root, 'g.sock');
        const upstream = { path: '' };
        gate = await herdrGate(path, () => upstream.path);
        world = await columnsWorld({ HERDR_SOCKET_PATH: path, HERDR_SOCKET: path });
        upstream.path = world.world.herdr.path;
    });

    after(async () => {
        await gate.close();
        await world.close();
        fixture.clean();
    });

    test('the column is opened once, though a snapshot taken before the open arrives after it', { timeout: 30_000 }, async () => {
        world.show(opened);
        const opening = gate.hold('plugin.pane.open');
        await world.started();
        await opening.arrived();
        const stale = gate.hold('session.snapshot');
        world.world.herdr.push({ event: 'layout_updated', data: { type: 'layout_updated', tab_id: 'w1:t1' } });
        await stale.arrived();
        world.show(afterOpen);
        opening.release();
        await world.world.awaitLog(/column opened \(w1:p9, side\)/);
        stale.release();
        await reconciled(world, 2);
        assert.equal(opens(world), 1);
    });

    test('the column the stale snapshot lacked is not closed, and the log says it opened once', { timeout: 30_000 }, () => {
        assert.deepEqual(closed(world), []);
        assert.equal(world.world.log().match(/column opened \(/g)?.length, 1);
    });
});
