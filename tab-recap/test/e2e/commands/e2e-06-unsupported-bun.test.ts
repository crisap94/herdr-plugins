import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderRefusal, supportOf } from '#src/host/policy.mjs';
import { bunHost } from '#src/host/bun-host.mjs';
import type { Host } from '../../../src/host/bun-host.mjs';
import type { LauncherKind } from '../../../src/host/launch.mjs';
import { launched as launchedIn, stayingPane } from '#test/support/launch-host.ts';
import { fakeCliDeps, runCli } from '#test/support/cli-in-process.ts';
import { scratch } from '@stateforge-labs/workplaces-git/testkit';
import { BUN_CACHE_OFF } from '#test/support/bun-env.ts';
import { evalWorld, type EvalWorld } from '../support/eval-world.ts';

const PLUGIN = join(import.meta.dirname, '..', '..', '..');
const OLD: Host = { bunVersion: '1.0.0', execPath: '/old/bin/bun', platform: 'macos', path: '' };
const LINUX: Host = { ...OLD, platform: 'linux' };

interface Launched {
    readonly code: number;
    readonly out: string;
    readonly err: string;
}

const hostOf = (host: Host): Host => host;

const processOn = (platform: string): Host => bunHost({ versions: { bun: '1.0.0' }, version: 'v26.3.0', execPath: '/b/bun', platform, env: { PATH: '/a:/b' } });

const withVersion = (bunVersion: string, platform: Host['platform'] = 'linux'): Host => ({ ...OLD, bunVersion, platform });

const launched = async (kind: LauncherKind, host: Host, argv: readonly string[] = [], locale = 'en'): Promise<Launched> => {
    const done = await launchedIn(kind, host, argv, locale);
    return { code: done.status, out: done.out, err: done.err };
};

describe('a command, the daemon and a pane on a Bun that is too old', () => {
    const fixture = scratch('tab-recap-launch-e2e-');

    after(() => {
        fixture.clean();
    });

    test('a supported Bun loads the entry for a command, the daemon and a pane, without a word of its own', { timeout: 30_000 }, async () => {
        for (const kind of ['command', 'daemon', 'pane'] as const) {
            for (const version of ['1.4.4', '1.5.0', '2.0.0']) {
                const done = await launched(kind, withVersion(version));
                assert.deepEqual([done.code, done.out, done.err], [0, 'entry ran\n', ''], `${kind} on ${version}`);
            }
        }
    });

    test('a command on a Bun below 1.4.4 stops with the refusal on stderr, exit 1, no stack and the entry never loaded', { timeout: 30_000 }, async () => {
        const done = await launched('command', hostOf(OLD), ['refresh']);
        assert.equal(done.code, 1);
        assert.match(done.err, /^tab-recap needs Bun >= 1\.4\.4, but this is 1\.0\.0 \(\/old\/bin\/bun\)\.\nTo fix it:\n  1\. Install Bun >= 1\.4\.4 \(/);
        assert.doesNotMatch(done.err, /\n\s+at /);
        assert.equal(done.out, '');
    });

    test('the edge falls between 1.4.3 and 1.4.4: older, blank, unreadable and Node versions are refused', { timeout: 30_000 }, async () => {
        for (const version of ['1.4.3', '1.3.99', '0.9.0', 'banana', '', 'node v24.21.0']) {
            const done = await launched('command', withVersion(version), ['refresh']);
            assert.equal(done.code, 1, `[${version}]`);
            assert.equal(done.out, '', `[${version}]`);
            assert.match(done.err, new RegExp(`but this is ${version.replace('.', '\\.')} \\(`), `[${version}]`);
        }
    });

    test('a Node that runs the launcher is read by the Host adapter as no Bun and refused', { timeout: 30_000 }, async () => {
        const node = bunHost({ versions: {}, version: 'v24.21.0', execPath: '/n/node', platform: 'linux', env: { PATH: '/x' } });
        const done = await launched('command', node, ['refresh']);
        assert.equal(done.code, 1);
        assert.match(done.err, /^tab-recap needs Bun >= 1\.4\.4, but this is node v24\.21\.0 \(\/n\/node\)\./);
        assert.equal(done.out, '');
    });

    test('the Host adapter names the OS family: darwin gets the macOS steps, linux and an unknown OS the Linux ones', { timeout: 30_000 }, async () => {
        const darwin = await launched('command', processOn('darwin'), ['refresh']);
        const linux = await launched('command', processOn('linux'), ['refresh']);
        const other = await launched('command', processOn('freebsd'), ['refresh']);
        assert.match(darwin.err, /brew install oven-sh\/bun\/bun[\s\S]*launchctl setenv PATH/);
        assert.doesNotMatch(linux.err, /brew|launchctl/);
        assert.equal(other.err, linux.err);
    });

    test('the steps follow the OS: macOS has brew and the launcher PATH, Linux has neither', { timeout: 30_000 }, async () => {
        const mac = await launched('command', hostOf(OLD), ['refresh']);
        assert.match(mac.err, /brew install oven-sh\/bun\/bun · mise use -g bun@latest · curl -fsSL https:\/\/bun\.sh\/install \| bash/);
        assert.match(mac.err, /herdr server stop[\s\S]*launchctl setenv PATH/);
        const linux = await launched('command', hostOf(LINUX), ['refresh']);
        assert.match(linux.err, /curl -fsSL https:\/\/bun\.sh\/install \| bash · mise use -g bun@latest/);
        assert.doesNotMatch(linux.err, /brew|launchctl/);
        assert.match(linux.err, /\n  2\. Run: herdr server stop\n  3\. Open a new terminal, check that `bun --version` prints 1\.4\.4 or newer/);
    });

    test('the English refusal is the fallback text word for word, for both platforms', { timeout: 30_000 }, async () => {
        for (const host of [OLD, LINUX]) {
            const refusal = supportOf({ bunVersion: host.bunVersion, platform: host.platform });
            const done = await launched('command', hostOf(host), ['refresh']);
            assert.equal(refusal.ok ? null : done.err, refusal.ok ? null : `${renderRefusal(refusal, host.execPath)}\n`);
            assert.equal(refusal.ok, false);
        }
    });

    test('`status` goes on: it loads the entry on a Bun that is too old and reports itself', { timeout: 30_000 }, async () => {
        const done = await launched('command', hostOf(OLD), ['status']);
        assert.deepEqual([done.code, done.out, done.err], [0, 'entry ran\n', '']);
    });

    test('the daemon stops with one dated line on stderr and exit 1', { timeout: 30_000 }, async () => {
        const done = await launched('daemon', hostOf(LINUX));
        assert.equal(done.code, 1);
        assert.match(done.err, /^\d{4}-\d\d-\d\dT[\d:.]+Z tab-recap needs Bun >= 1\.4\.4, but this is 1\.0\.0/);
        assert.match(done.err, /curl -fsSL https:\/\/bun\.sh\/install \| bash · mise use -g bun@latest/);
        assert.equal(done.err.split('\n').filter((line) => /^\d{4}-/.test(line)).length, 1);
        assert.equal(done.out, '');
    });

    test('the refusal follows the interface language, with the same steps, for command and daemon', { timeout: 30_000 }, async () => {
        const english = await launched('command', hostOf(OLD), ['refresh']);
        const spanish = await launched('command', hostOf(OLD), ['refresh'], 'es');
        assert.equal(spanish.code, 1);
        assert.match(spanish.err, /^tab-recap necesita Bun >= 1\.4\.4, pero este es 1\.0\.0 \(\/old\/bin\/bun\)\.\nPara arreglarlo:\n  1\. Instala Bun >= 1\.4\.4 \(/);
        assert.match(spanish.err, /launchctl setenv PATH/);
        assert.equal(spanish.err.split('\n').length, english.err.split('\n').length);
        const daemon = await launched('daemon', hostOf(LINUX), [], 'es');
        assert.match(daemon.err, /Z tab-recap necesita Bun >= 1\.4\.4, pero este es 1\.0\.0/);
        assert.doesNotMatch(daemon.err, /brew|launchctl/);
    });

    test('a pane shows the refusal drawn for a terminal, stays until SIGTERM, then leaves quietly with exit 0', { timeout: 30_000 }, async () => {
        const pane = stayingPane(OLD);
        try {
            await pane.until('herdr server stop');
            assert.match(pane.out(), /needs Bun >= 1\.4\.4, but this is 1\.0\.0/);
            assert.match(pane.out(), /\r\n/);
            assert.doesNotMatch(pane.out(), /entry ran/);
            assert.deepEqual(pane.exits(), [], 'it stays');
            assert.equal(pane.err(), '');
            pane.terminate();
            assert.deepEqual(pane.exits(), [0]);
        } finally {
            pane.close();
        }
    });
});

describe('the commands the manifest launches, run as the manifest says', () => {
    let world: EvalWorld;
    const manifest = readFileSync(join(PLUGIN, 'herdr-plugin.toml'), 'utf8');
    const commands = [...manifest.matchAll(/^command = \[(.*)\]$/gm)].map((found) => [...(found[1] ?? '').matchAll(/"([^"]*)"/g)].map((word) => word[1] ?? ''));

    before(() => {
        world = evalWorld({ judge: 'none' });
    });

    after(() => {
        world.close();
    });

    test('every command is the run script or a bun build step, never a flag first, and every script is a file of the plugin', { timeout: 30_000 }, () => {
        assert.ok(commands.length >= 14);
        for (const command of commands) {
            assert.ok(command[0] === 'sh' || command[0] === 'bun', command.join(' '));
            assert.match(command[1] ?? '', /^[^-]/, `a flag leads: ${command.join(' ')}`);
        }
        for (const command of commands.filter((one) => one[1] !== 'install')) {
            assert.ok(readFileSync(join(PLUGIN, command[1] ?? '')).length > 0, command.join(' '));
        }
    });

    test('the commands that do not start anything run to their own answer: status says itself, the tab commands say no tab', { timeout: 30_000 }, async () => {
        const expected: Readonly<Record<string, number>> = { status: 0, refresh: 3, column: 3, compact: 3, show: 3 };
        const ran: string[] = [];
        for (const command of commands.filter((one) => one[0] === 'sh' && one[1] === 'bin/run' && expected[one[2] ?? ''] !== undefined)) {
            const result = await world.run(command.slice(2));
            assert.equal(result.code, expected[command[2] ?? ''], `${command.join(' ')}: ${result.stderr}`);
            ran.push(command[2] ?? '');
        }
        assert.deepEqual(ran.toSorted(), ['column', 'compact', 'refresh', 'show', 'status']);
    });
});

describe('the daemon a command spawns', () => {
    const fixture = scratch('tab-recap-start-e2e-');

    after(() => {
        fixture.clean();
    });

    test('start launches it as the Bun that ran the command and its launcher alone, with no flag and no warning switch', { timeout: 30_000 }, async () => {
        const state = join(fixture.root, 'state');
        mkdirSync(state, { recursive: true });
        const spawned: { command: string; args: readonly string[]; env: unknown }[] = [];
        const deps = fakeCliDeps();
        const env = { PATH: process.env['PATH'] ?? '', HOME: fixture.root, HERDR_PLUGIN_CONFIG_DIR: join(fixture.root, 'config'), TAB_RECAP_STATE: state, TAB_RECAP_LOCALE: 'en', TAB_RECAP_SCOPE: 'off', ...BUN_CACHE_OFF };
        const started = await runCli(['start'], { env }, { ...deps, ensure: { spawn: (command, args, options): { pid: number; unref: () => void } => { spawned.push({ command, args, env: options.env }); return { pid: 4321, unref: (): void => undefined }; } } });
        assert.equal(started.status, 0, started.stderr);
        assert.equal(spawned.length, 1);
        assert.deepEqual([spawned[0]?.command, spawned[0]?.args], [process.execPath, [join(PLUGIN, 'src', 'daemon', 'launch.mjs')]]);
        assert.doesNotMatch(JSON.stringify(spawned[0]?.env), /disable-warning/);
    });
});
