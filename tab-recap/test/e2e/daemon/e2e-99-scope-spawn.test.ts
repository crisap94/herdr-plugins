import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scratch } from '@stateforge-labs/workplaces-git/testkit';
import { NOT_SCOPED } from '#src/adapters/os/scope-spawn.ts';
import { en } from '#src/i18n/en.ts';
import { ensureDaemon } from '../../../bin/ensure-daemon.ts';
import { lineOf } from '#test/support/launch-line.ts';

const fixture = scratch('e2e-99-');

after(() => {
    fixture.clean();
});

interface Started {
    readonly command: string;
    readonly args: readonly string[];
    readonly log: string;
}

const readText = (path: string): string => { try { return readFileSync(path, 'utf8'); } catch { return ''; } };

function toolsIn(name: string, scope: 'fake' | 'none'): { readonly bin: string; readonly argv: string } {
    const bin = join(fixture.root, name, 'bin');
    const argv = join(fixture.root, name, 'argv.log');
    mkdirSync(bin, { recursive: true });
    if (scope === 'fake') {
        writeFileSync(join(bin, 'systemd-run'), `#!/bin/sh\necho "$*" >> '${argv}'\nexit 0\n`);
        chmodSync(join(bin, 'systemd-run'), 0o755);
    }
    return { bin, argv };
}

async function started(name: string, env: Readonly<Record<string, string>>): Promise<Started> {
    const root = join(fixture.root, name, 'state');
    const launcher = join(fixture.root, name, 'never-spawned');
    const spawned: { command: string; args: readonly string[] }[] = [];
    const ensured = await ensureDaemon({
        root, line: lineOf(process.execPath, [launcher]), mode: 'replace', host: 'terminal', env: { HOME: join(fixture.root, name, 'home'), ...env }, markerRoots: [], wedged: 'quiet', makeRoot: true, markers: 'check', messages: en.cli,
        deps: { spawn: (command, args) => { spawned.push({ command, args }); return { pid: undefined, unref: (): void => undefined }; }, log: () => undefined },
    });
    assert.equal(ensured, 'started');
    assert.equal(spawned.length, 1);
    const [only] = spawned;
    assert.ok(only !== undefined);
    return { command: only.command, args: [...only.args], log: readText(join(root, 'daemon.log')) };
}

test('with systemd-run available, the starter wraps the daemon in a user scope', { timeout: 30_000 }, async () => {
    const tools = toolsIn('scoped', 'fake');
    const run = await started('scoped', { PATH: tools.bin, TAB_RECAP_SCOPE: '' });
    assert.deepEqual(readFileSync(tools.argv, 'utf8').split('\n').filter((line) => line !== ''), ['--user --scope --quiet --collect true']);
    assert.equal(run.command, 'systemd-run');
    const scoped = /^--user --scope --quiet --collect --unit=tab-recap-[0-9a-f]{8}-\d+ -- (\S+) (\S+)$/.exec(run.args.join(' '));
    assert.ok(scoped !== null, run.args.join(' '));
    assert.equal(scoped[1], process.execPath);
    assert.match(scoped[2] ?? '', /[\\/]never-spawned$/);
    assert.doesNotMatch(run.log, new RegExp(NOT_SCOPED));
});

test('without systemd-run the starter still starts the daemon, unscoped, and says so once', { timeout: 30_000 }, async () => {
    const tools = toolsIn('plain', 'none');
    const run = await started('plain', { PATH: tools.bin, TAB_RECAP_SCOPE: '' });
    assert.equal(run.command, process.execPath);
    assert.deepEqual(run.args.map((arg) => arg.endsWith('never-spawned')), [true]);
    assert.equal(run.log.split(NOT_SCOPED).length - 1, 1, run.log);
});

test('TAB_RECAP_SCOPE=off never runs systemd-run', { timeout: 30_000 }, async () => {
    const tools = toolsIn('off', 'fake');
    const run = await started('off', { PATH: tools.bin, TAB_RECAP_SCOPE: 'off' });
    assert.equal(existsSync(tools.argv), false);
    assert.equal(run.command, process.execPath);
    assert.doesNotMatch(run.log, new RegExp(NOT_SCOPED));
});
