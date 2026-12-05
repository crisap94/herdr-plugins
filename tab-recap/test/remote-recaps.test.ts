import { test } from 'node:test';
import assert from 'node:assert/strict';
import { duration, instant, must, type Instant, parseNonEmptyText, parseText, textOf } from '@stateforge-labs/session-ledger';
import { HcCoreRemoteGui, type RemoteWire } from '#src/adapters/herdr-core/remote-gui.ts';
import { duration as coreDuration } from '#src/adapters/herdr-core/sdk-core.ts';
import { guiIndexRow } from '#src/recap/application/gui-index-build.ts';
import { mergeRemote, type RemoteSide } from '#src/recap/application/gui-remote-merge.ts';
import { RemoteRecaps } from '#src/recap/application/remote-recaps.ts';
import { guiTabOf } from '#src/recap/application/gui-tab-build.ts';
import { BLANK_READS } from '#src/recap/application/gui-tab-reads.ts';
import { parseGuiTab } from '#src/recap/domain/gui-tab.ts';
import type { SeenLane } from '#src/recap/domain/lane.ts';
import { isRemoteLane, parseRemoteLane, remoteLaneOf, remotePaneId } from '#src/recap/domain/remote-lane.ts';
import { blankRecap } from '@stateforge-labs/session-ledger';
import { ManualTime } from '#test/support/manual-time.ts';
import { FakeRemoteGui } from '#test/fakes/remote-gui.ts';
import { remoteDoc, remoteRow } from '#test/support/remote-docs.ts';
import { paneId, tabId } from '#test/support/ids.ts';
import { laneRecord, viewRecord } from '#test/support/tab-view-records.ts';

const MACHINE = 'homelab-lxc';
const TAB = 'tb1220000000000000000000000000000a';
const DIR = '.local/state/herdr/plugins/tab-recap/desktop/gui';

const laneOf = (machine: string, terminal: string, tab: string, status = 'idle'): SeenLane => ({ paneId: textOf(`${machine}/${terminal}`), tabId: textOf(tab), workspaceId: textOf('sp1'), agent: textOf('claude'), status: textOf(status), cwd: textOf('/srv'), title: textOf('remote lane') });

interface Rig {
    readonly gui: FakeRemoteGui;
    readonly time: ManualTime;
    readonly recaps: RemoteRecaps;
    readonly changed: string[];
    readonly log: string[];
    readonly held: { lanes: SeenLane[] };
}

function rigOf(): Rig {
    const gui = new FakeRemoteGui();
    const time = new ManualTime(instant(1_000_000));
    const changed: string[] = [];
    const log: string[] = [];
    const held = { lanes: [laneOf(MACHINE, 't22', TAB)] };
    const recaps = new RemoteRecaps({
        gui, lanes: (): SeenLane[] => held.lanes, path: must(parseNonEmptyText(DIR)), now: (): Instant => time.clock.now(), timers: time.timers, log: (line): void => { log.push(line); }, changed: (tab): void => { changed.push(tab); }, shown: (): 'present' => 'present',
    });
    return { gui, time, changed, log, held, recaps };
}

function onlySide(rig: Rig): RemoteSide {
    const [side] = rig.recaps.sidesOf(tabId(TAB));
    if (side === undefined) { throw new Error('the tab has no remote side'); }
    return side;
}

const publish = (rig: Rig, at: number): void => {
    const doc = remoteDoc(TAB, 't22', 'Remote work', at);
    rig.gui.put(MACHINE, `${DIR}/index.json`, JSON.stringify({ version: 1, tabs: [remoteRow(doc)] }));
    rig.gui.put(MACHINE, `${DIR}/${TAB}.json`, JSON.stringify(doc));
};

test('a remote lane id is a machine and a terminal split at the last slash, and a local id is not one', () => {
    const parsed = parseRemoteLane('homelab-lxc/t22');
    assert.ok(parsed.kind === 'ok');
    assert.deepEqual([parsed.value.machine, parsed.value.terminal], ['homelab-lxc', 't22']);
    assert.equal(remoteLaneOf(paneId('a/b/t1'))?.machine, 'a/b');
    assert.equal(isRemoteLane(paneId('t22')), 'absent');
    assert.equal(isRemoteLane(paneId('w1:p2')), 'absent');
    assert.equal(parseRemoteLane('/t22').kind, 'err');
    assert.equal(parseRemoteLane('machine/').kind, 'err');
    const lane = remoteLaneOf(paneId('homelab-lxc/t22'));
    assert.ok(lane !== null);
    assert.equal(remotePaneId(lane), 'homelab-lxc/t22');
});

test('the tab parser reads what the publisher writes and refuses a document that is not version 2', () => {
    const doc = remoteDoc(TAB, 't22', 'Remote work', 5);
    assert.equal(parseGuiTab(doc).kind, 'ok');
    assert.equal(parseGuiTab({ ...doc, version: 1 }).kind, 'err');
    assert.equal(parseGuiTab({ ...doc, lanes: [{ pane: 'x' }] }).kind, 'err');
    assert.equal(parseGuiTab('nothing').kind, 'err');
});

test('the remote reader sends on, path and the next line when a reply is paged, and joins the pages', async () => {
    const sent: Record<string, unknown>[] = [];
    const wire: RemoteWire = {
        call: (_method, params) => {
            sent.push({ ...params });
            const paged = sent.length === 1;
            return Promise.resolve({ kind: 'answer', value: paged ? { first: 1, last: 1, lines: 2, text: 'one' } : { first: 2, last: 2, lines: 2, text: 'two' } } as never);
        },
    };
    const read = await new HcCoreRemoteGui(wire, coreDuration(1000)).read(must(parseNonEmptyText(MACHINE)), must(parseNonEmptyText('a/b.json')));
    assert.deepEqual(read, { kind: 'file', text: 'one\ntwo' });
    assert.deepEqual(sent, [{ on: MACHINE, path: 'a/b.json' }, { on: MACHINE, path: 'a/b.json', ['offset']: 2 }]);
    assert.ok(sent.every((one) => !('machine' in one)));
});

test('a touch reads the index, then a tab file only when its at is new, and says which tab changed', async () => {
    const rig = rigOf();
    publish(rig, 100);
    await rig.recaps.refresh(must(parseNonEmptyText(MACHINE)));
    assert.equal(rig.gui.calls.length, 2);
    assert.deepEqual(rig.changed, [TAB]);
    await rig.recaps.refresh(must(parseNonEmptyText(MACHINE)));
    assert.equal(rig.gui.calls.length, 3, 'the index only');
    publish(rig, 200);
    await rig.recaps.refresh(must(parseNonEmptyText(MACHINE)));
    assert.equal(rig.gui.calls.length, 5);
    const side = onlySide(rig);
    assert.equal(side.doc?.at, 200);
    assert.equal(side.stale, 'no');
    assert.ok(rig.gui.calls.every((call) => call.machine === MACHINE));
});

test('at most one read is in flight for a machine, and the touches that came meanwhile make one more pass', async () => {
    const rig = rigOf();
    publish(rig, 100);
    const release = rig.gui.hold();
    const machine = must(parseNonEmptyText(MACHINE));
    const running = [rig.recaps.refresh(machine), rig.recaps.refresh(machine), rig.recaps.refresh(machine)];
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    release();
    await Promise.all(running);
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    await new Promise<void>((resolve) => { setImmediate(resolve); });
    assert.equal(rig.gui.mostAtOnce(), 1);
    assert.ok(rig.gui.calls.length >= 3);
});

test('a read that never answers ends at the timeout and the machine counts as unreadable', async () => {
    const rig = rigOf();
    publish(rig, 100);
    await rig.recaps.refresh(must(parseNonEmptyText(MACHINE)));
    rig.gui.hang();
    const pending = rig.recaps.refresh(must(parseNonEmptyText(MACHINE)));
    await rig.time.advance(duration(16_000));
    await pending;
    const side = onlySide(rig);
    assert.equal(side.stale, 'yes');
    assert.equal(side.doc?.at, 100, 'the last good copy stays');
    assert.equal(rig.log.length, 1);
});

test('the sixty second timer asks again only while a remote lane exists', async () => {
    const rig = rigOf();
    publish(rig, 100);
    rig.recaps.start();
    await rig.time.advance(duration(60_000));
    const asked = rig.gui.calls.length;
    assert.ok(asked >= 2);
    rig.held.lanes = [];
    await rig.time.advance(duration(120_000));
    assert.equal(rig.gui.calls.length, asked);
    rig.recaps.close();
});

test('a document that does not parse is logged once and the copy before it stays', async () => {
    const rig = rigOf();
    publish(rig, 100);
    const machine = must(parseNonEmptyText(MACHINE));
    await rig.recaps.refresh(machine);
    rig.gui.put(MACHINE, `${DIR}/${TAB}.json`, '{"version":2');
    rig.gui.put(MACHINE, `${DIR}/index.json`, JSON.stringify({ version: 1, tabs: [{ ...remoteRow(remoteDoc(TAB, 't22', 'Remote work', 300)) }] }));
    await rig.recaps.refresh(machine);
    await rig.recaps.refresh(machine);
    assert.equal(rig.log.length, 1);
    const side = onlySide(rig);
    assert.deepEqual([side.doc?.at, side.stale], [100, 'yes']);
});

function sidesFor(machine: string, terminal: string, at: number, stale: 'yes' | 'no' = 'no', readAt: number | null = at): RemoteSide {
    const doc = remoteDoc(TAB, terminal, `${machine} work`, at);
    const parsed = parseGuiTab(doc);
    const row = rowOf(doc);
    return {
        machine: must(parseNonEmptyText(machine)), lanes: [laneRecord({ pane: `${machine}/${terminal}`, agent: 'claude', status: 'blocked', title: 'on the machine', cwd: '/srv' })],
        doc: parsed.kind === 'ok' ? parsed.value : null, row, readAt: readAt === null ? null : instant(readAt), stale,
    };
}

function rowOf(doc: Record<string, unknown>): RemoteSide['row'] {
    const typed = guiTabOf(blankRecap(tabId(TAB)), null, instant(Number(doc['at'])), BLANK_READS);
    return { ...guiIndexRow(typed), headline: must(parseText('the remote headline')) };
}

const localTab = (lanes: readonly string[]): ReturnType<typeof guiTabOf> => guiTabOf(blankRecap(tabId(TAB)), viewRecord({ tab: TAB, column: null, at: 1, lanes: lanes.map((pane) => ({ pane, agent: 'claude', status: 'working', title: pane, cwd: null })) }), instant(9_000), BLANK_READS);

test('two machines on a tab with a local lane append both remote task lists under their machine prefixes and take the newer recap', () => {
    const merged = mergeRemote(localTab(['t1']), [sidesFor('alpha', 't3', 100), sidesFor('beta', 't4', 200)], instant(10_000));
    assert.deepEqual(merged.lanes.map((lane) => [lane.pane, lane.machine ?? null]), [['t1', null], ['alpha/t3', 'alpha'], ['beta/t4', 'beta']]);
    assert.deepEqual(merged.tasks.map((task) => task.id), ['alpha/t1', 'beta/t1']);
    assert.equal(merged.status, 'blocked');
});

test('a machine that was never read adds one warning that says no recap came, and one that is old says its age', () => {
    const never = mergeRemote(localTab(['t1']), [sidesFor('alpha', 't3', 100, 'yes', null)], instant(10_000));
    assert.equal(never.warnings.length, 1);
    assert.match(never.warnings[0] ?? '', /alpha/);
    const old = mergeRemote(localTab(['t1']), [sidesFor('alpha', 't3', 100, 'yes', 10_000 - 5 * 60_000)], instant(10_000));
    assert.equal(old.warnings.length, 1);
    assert.match(old.warnings[0] ?? '', /alpha.*5/);
});
