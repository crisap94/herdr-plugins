import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeHcCore, later } from '@stateforge-labs/herdr-sdk/core/test-kit';
import { must, parseCount, parseDirectory, parseText } from '@stateforge-labs/session-ledger';
import { desktopFrontend } from '#src/adapters/desktop/frontend.ts';
import type { HcCoreFleet } from '#src/adapters/herdr-core/fleet.ts';
import type { FleetFrame } from '#src/ports/fleet-source.ts';
import { dataOfFrame } from '#test/support/frames.ts';
import { paneId } from '#test/support/ids.ts';

type Row = Record<string, unknown>;

const PID = 4242;
const REMOTE = 'homelab-lxc/t22';
const labels: Row = { 'herdr.tab': 'tb1', 'herdr.space': 'sp1', where: 'S / 1' };
const agent = (address: string, state: string): Row => ({ address, state: 'live', cwd: '/work', title: address, labels, foreground: { pid: PID, cwd: '/work', name: 'claude' }, status: { app: 'claude-code', state } });

let core: FakeHcCore;
let fleet: HcCoreFleet;
let session: (pane: ReturnType<typeof paneId>) => Promise<unknown>;
let home: string;
const frames: FleetFrame[] = [];

before(async () => {
    home = mkdtempSync(join(tmpdir(), 'remote-guard-'));
    mkdirSync(join(home, '.claude', 'sessions'), { recursive: true });
    writeFileSync(join(home, '.claude', 'sessions', `${PID}.json`), JSON.stringify({ pid: PID, sessionId: 'local-session' }));
    core = await FakeHcCore.start();
    core.terminals = [agent('t1', 'idle'), agent(REMOTE, 'working')];
    const frontend = desktopFrontend(core.path, must(parseDirectory(join(home, '.claude'))));
    fleet = frontend.fleet as HcCoreFleet;
    session = (pane): Promise<unknown> => frontend.session(pane);
});

after(async () => {
    await fleet.shutdown();
    await core.stop();
    rmSync(home, { recursive: true, force: true });
});

test('a remote lane whose pid is a local Claude session is no lane of the daemon and gets no session', async () => {
    const snap = await fleet.snapshot();
    assert.ok(snap.kind === 'snapshot');
    assert.deepEqual(snap.seen.lanes.map((lane) => [lane.paneId, lane.session]), [['t1', 'local-session']]);
    assert.equal(await session(paneId('t1')), 'local-session');
    assert.equal(await session(paneId(REMOTE)), null);
    assert.deepEqual(fleet.remoteLanes().map((lane) => [lane.paneId, lane.session ?? null, lane.status]), [[REMOTE, null, 'working']]);
});

test('a status change of a remote lane makes no frame for the daemon but tells the remote reader', async () => {
    const told: string[] = [];
    fleet.onRemoteChange((tab) => { told.push(tab); });
    const stream = await fleet.subscribe();
    assert.ok(stream.kind === 'stream');
    void (async (): Promise<void> => { for await (const frame of stream.stream.frames()) { frames.push(frame); } })();
    const deadline = Date.now() + 5000;
    while (core.subscribed < 1 && Date.now() < deadline) { await later(20); }
    told.length = 0;
    core.terminals = [agent('t1', 'idle'), agent(REMOTE, 'blocked')];
    core.event('status', REMOTE, { records: {}, reported: true, status: { app: 'claude-code', state: 'blocked' } });
    core.event('status', 't1', { records: {}, reported: true, status: { app: 'claude-code', state: 'working' } });
    while (frames.length < 1 && Date.now() < deadline) { await later(20); }
    await later(100);
    assert.deepEqual(frames.map((frame) => String(dataOfFrame(frame)['pane_id'])), ['t1']);
    assert.deepEqual(told, ['tb1']);
    stream.stream.close();
});

test('the screen of a remote lane is never read and a prompt to it is refused before it reaches the core', async () => {
    const read = await fleet.readScreen(paneId(REMOTE), must(parseCount(5)));
    assert.equal(read.kind, 'unknown');
    const sent = await fleet.agents().prompt(paneId(REMOTE), must(parseText('hello')), undefined, { stall: 'refuses-stall' });
    assert.equal(sent.kind, 'unknown');
    const status = await fleet.agents().status(paneId(REMOTE));
    assert.equal(status.kind, 'unknown');
    assert.deepEqual(core.seen.filter((each) => each.method.startsWith('terminal.') && each.method !== 'terminal.list' && String(each.params['terminal']) === REMOTE), []);
});
