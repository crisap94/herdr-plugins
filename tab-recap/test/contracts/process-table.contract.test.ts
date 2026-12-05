import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { must, textOf, type Text } from '@stateforge-labs/session-ledger';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import { commandKind, daemonLiveness, systemProcessTable, type ProcessTable } from '#src/adapters/os/process-table.ts';
import { isDaemonCommand } from '../../bin/stop-marker.ts';
import { FakeProcessTable, processRow } from '../support/fake-process-table.ts';

const OWN = must(parsePid(process.pid));
const DAEMON_LINE = '/usr/bin/bun /home/u/checkout/tab-recap/src/daemon/launch.mjs';
const PS_OUTPUT = `${DAEMON_LINE}\n`;

const pidMax = (): number => {
    try {
        return Number(readFileSync('/proc/sys/kernel/pid_max', 'utf8').trim());
    } catch {
        return 99_999;
    }
};

const beyond: Pid = must(parsePid(pidMax() + 1));

const NO_PS = (): null => null;
const cannedPs = (pid: Pid): Text | null => (pid === OWN ? textOf(PS_OUTPUT) : null);

interface Subject {
    readonly name: string;
    readonly make: () => ProcessTable;
    readonly fromPs: () => ProcessTable;
}

const subjects: readonly Subject[] = [
    { name: 'system', make: () => systemProcessTable({ ps: NO_PS }), fromPs: () => systemProcessTable({ proc: NO_PS, ps: cannedPs }) },
    { name: 'fake', make: () => new FakeProcessTable([processRow(process.pid, process.argv.join(' '))]), fromPs: () => new FakeProcessTable([processRow(process.pid, PS_OUTPUT)]) },
];

for (const { name, make, fromPs } of subjects) {
    test(`${name}: the own pid is alive`, () => {
        assert.equal(make().alive(OWN), 'live');
    });

    test(`${name}: the own pid's command is readable and is not a daemon`, () => {
        const table = make();
        const command = table.command(OWN);
        assert.notEqual(command, null);
        assert.ok((command ?? '').length > 0);
        assert.equal(daemonLiveness(table, OWN), 'dead');
    });

    test(`${name}: a pid above pid_max is dead and has no command`, () => {
        const table = make();
        assert.equal(table.alive(beyond), 'dead');
        assert.equal(table.command(beyond), null);
        assert.equal(daemonLiveness(table, beyond), 'dead');
    });

    test(`${name}: isDaemonCommand is pure: the same line gives the same answer and reads no table`, () => {
        const table = make();
        const own = table.command(OWN) ?? textOf('');
        assert.equal(commandKind(own), commandKind(own));
        assert.equal(commandKind(textOf(DAEMON_LINE)), 'daemon');
        assert.equal(commandKind(textOf('/x/src/daemon/launch-desktop.mjs')), 'daemon');
        assert.equal(commandKind(textOf('/x/dist/tab-recap launch daemon')), 'daemon');
        assert.equal(commandKind(textOf('/x/dist/tab-recap launch column')), 'other');
        assert.equal(commandKind(textOf('bun src/column/launch.mjs')), 'other');
        assert.equal(isDaemonCommand(own), commandKind(own) === 'daemon');
        assert.equal(isDaemonCommand(DAEMON_LINE), true);
        assert.equal(table.alive(OWN), 'live');
    });

    test(`${name}: canned ps output parses into a live daemon`, () => {
        const table = fromPs();
        assert.equal(table.command(OWN), PS_OUTPUT);
        assert.equal(daemonLiveness(table, OWN), 'live');
    });
}

test('system: a failed ps answers no command', () => {
    const table = systemProcessTable({ proc: NO_PS, ps: NO_PS });
    assert.equal(table.command(OWN), null);
    assert.equal(daemonLiveness(table, OWN), 'dead');
});

test('fake: an exited row is dead and keeps no command', () => {
    const table = new FakeProcessTable([processRow(4242, DAEMON_LINE)]);
    const pid = must(parsePid(4242));
    assert.equal(daemonLiveness(table, pid), 'live');
    table.exit(pid);
    assert.equal(table.alive(pid), 'dead');
    assert.equal(table.command(pid), null);
});
