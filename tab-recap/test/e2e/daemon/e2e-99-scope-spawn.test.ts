import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { scratch } from '@stateforge-labs/workplaces-git/testkit';
import { NOT_SCOPED } from '#src/adapters/os/scope-spawn.ts';
import { daemonWorld, type DaemonWorld } from '../support/daemon-world.ts';

const fixture = scratch('e2e-99-');
const worlds: DaemonWorld[] = [];

after(async () => {
    for (const world of worlds) {
        await world.close();
    }
    fixture.clean();
});

function toolsIn(name: string, scope: 'fake' | 'none'): { readonly bin: string; readonly argv: string } {
    const bin = join(fixture.root, name, 'bin');
    const argv = join(fixture.root, name, 'argv.log');
    mkdirSync(bin, { recursive: true });
    for (const tool of ['sh', 'git']) {
        const found = (process.env['PATH'] ?? '').split(delimiter).map((directory) => join(directory, tool)).find((candidate) => { try { accessSync(candidate, constants.X_OK); return true; } catch { return false; } });
        if (found !== undefined) {
            symlinkSync(found, join(bin, tool));
        }
    }
    if (scope === 'fake') {
        writeFileSync(join(bin, 'systemd-run'), `#!/bin/sh\necho "$*" >> '${argv}'\nwhile [ $# -gt 0 ]; do\n    if [ "$1" = "--" ]; then shift; exec "$@"; fi\n    shift\ndone\nexit 0\n`);
        chmodSync(join(bin, 'systemd-run'), 0o755);
    }
    return { bin, argv };
}

async function started(env: Readonly<Record<string, string>>): Promise<DaemonWorld> {
    const world = await daemonWorld({ env, run: 'process' });
    worlds.push(world);
    const ran = await world.command('start');
    assert.equal(ran.code, 0, ran.stderr);
    await world.awaitLog(/daemon \d+ up, state in /);
    const pid = world.pidfile().pid;
    assert.ok(pid !== null && world.alive(pid), world.log());
    return world;
}

test('with systemd-run available, the daemon runs in a user scope', { timeout: 30_000 }, async () => {
    const tools = toolsIn('scoped', 'fake');
    const world = await started({ PATH: tools.bin, TAB_RECAP_SCOPE: '' });
    const lines = readFileSync(tools.argv, 'utf8').split('\n').filter((line) => line !== '');
    assert.equal(lines.length, 2, lines.join('\n'));
    assert.equal(lines[0], '--user --scope --quiet --collect true');
    const scoped = /^--user --scope --quiet --collect --unit=tab-recap-[0-9a-f]{8}-\d+ -- (\S+) (\S+)$/.exec(lines[1] ?? '');
    assert.ok(scoped !== null, lines[1]);
    assert.equal(scoped[1], process.execPath);
    assert.match(scoped[2] ?? '', /[\\/]src[\\/]daemon[\\/]launch\.mjs$/);
    assert.doesNotMatch(world.log(), new RegExp(NOT_SCOPED));
});

test('without systemd-run the daemon still starts', { timeout: 30_000 }, async () => {
    const tools = toolsIn('plain', 'none');
    const world = await started({ PATH: tools.bin, TAB_RECAP_SCOPE: '' });
    assert.equal(world.log().split(NOT_SCOPED).length - 1, 1, world.log());
});

test('TAB_RECAP_SCOPE=off never runs systemd-run', { timeout: 30_000 }, async () => {
    const tools = toolsIn('off', 'fake');
    const world = await started({ PATH: tools.bin, TAB_RECAP_SCOPE: 'off' });
    assert.equal(existsSync(tools.argv), false);
    assert.doesNotMatch(world.log(), new RegExp(NOT_SCOPED));
});
