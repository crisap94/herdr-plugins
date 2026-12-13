import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deliverHandoff, type DeliverDeps, type DeliverRequest, type DaemonReading } from '#src/recap/application/handoff-request.ts';
import { paneId } from '#test/support/ids.ts';
import { textOf, type Text, must } from '@stateforge-labs/session-ledger';
import { parsePid } from '#src/recap/domain/pid.ts';

const SOURCE = paneId('w1:p1');
const TARGET = paneId('w1:p2');
const ONE = must(parsePid(1));
const V24 = textOf('2.4.0');
const RUNNING: DaemonReading = { pid: ONE, version: V24 };

const request = (over: Partial<DeliverRequest> = {}): DeliverRequest => ({ from: SOURCE, to: TARGET, note: null, refresh: 'as-is', closed: null, ...over });
const depsOf = (daemon: DaemonReading, cli: Text | null = V24): DeliverDeps => ({ daemon: () => daemon, cliVersion: cli });

test('handing a lane to itself is refused before the daemon is read', async () => {
    assert.deepEqual(await deliverHandoff(request({ to: SOURCE }), depsOf({ pid: null, version: null })), { kind: 'refused', reason: 'source-equals-target' });
});

test('no running daemon is refused daemon-not-running', async () => {
    assert.deepEqual(await deliverHandoff(request(), depsOf({ pid: null, version: V24 })), { kind: 'refused', reason: 'daemon-not-running' });
});

test('a daemon whose recorded version differs from the CLI, or where either version is unknown, is refused daemon-outdated', async () => {
    const cases: readonly { daemon: DaemonReading; cli: Text | null }[] = [
        { daemon: { pid: ONE, version: textOf('2.3.0') }, cli: V24 },
        { daemon: { pid: ONE, version: null }, cli: V24 },
        { daemon: { pid: ONE, version: V24 }, cli: null },
        { daemon: { pid: ONE, version: null }, cli: null },
    ];
    for (const { daemon, cli } of cases) {
        assert.deepEqual(await deliverHandoff(request(), depsOf(daemon, cli)), { kind: 'refused', reason: 'daemon-outdated' }, JSON.stringify({ daemon, cli }));
    }
});

test('a daemon of the same version still gets no request row from this path: it is told to restart, since the thin client sends the handoff through the API', async () => {
    assert.deepEqual(await deliverHandoff(request(), depsOf(RUNNING)), { kind: 'refused', reason: 'daemon-outdated' });
});
