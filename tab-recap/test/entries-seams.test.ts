import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { platformOf } from '#src/host/bun-host.mjs';
import { launch } from '#src/host/launch.mjs';
import { run } from '../bin/commands/pane.ts';
import { runCommand } from '../bin/run-command.ts';
import { systemDeps, type CliIo } from '../bin/cli-ports.ts';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configOf } from '#src/daemon/config-of.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { readerOf } from '#test/fakes/environment.ts';

const home = mkdtempSync(join(tmpdir(), 'recap-entries-'));
const config = configOf(readerOf({}), fsPathOf(home));
after(() => { rmSync(home, { recursive: true, force: true }); });

const recording = (): { readonly io: CliIo; readonly out: string[]; readonly err: string[] } => {
    const out: string[] = [];
    const err: string[] = [];
    return { io: { out: (line) => { out.push(line); }, err: (line) => { err.push(line); } }, out, err };
};

test('an unknown command prints its usage on the injected stream and returns the usage exit code', async () => {
    const seen = recording();
    const code = await runCommand(['no-such-command'], {}, seen.io, systemDeps, config);
    assert.equal(code, 2);
    assert.deepEqual(seen.out, []);
    assert.match(seen.err.join('\n'), /^tab-recap: 2 — /);
});

test('a refresh with no tab in the injected environment says so and returns the not covered code', async () => {
    const seen = recording();
    assert.equal(await runCommand(['column'], {}, seen.io, systemDeps, config), 3);
    assert.match(seen.err.join('\n'), /^tab-recap: 3 — /);
});

test('a backend change writes the injected config folder and nothing outside it', async () => {
    const seen = recording();
    assert.equal(await runCommand(['backend', 'codex'], {}, seen.io, systemDeps, config), 0);
    assert.deepEqual(readdirSync(home), ['.config']);
    assert.match(readFileSync(join(config.configDirectory(), 'config.env'), 'utf8'), /TAB_RECAP_BACKEND=codex/);
    assert.equal(config.loadSettings().backend, 'codex');
});

test('the pane command hands its environment to the injected execve or spawn', () => {
    const calls: string[] = [];
    const lines: (readonly string[])[] = [];
    const code = run(['--mode', 'bar'], { execve: null, spawn: (file, args, env) => { calls.push(String(env['TAB_RECAP_SHAPE'])); lines.push([file, ...args]); return 7; } });
    assert.equal(code, 7);
    assert.deepEqual(calls, ['bar']);
    assert.deepEqual(lines, [[process.execPath, join(import.meta.dirname, '..', 'src', 'pane', 'launch.mjs')]]);
});

test('the launcher refuses a pane on the injected streams and exits through the injected exit', async () => {
    const written: string[] = [];
    const signals: string[] = [];
    const exited: number[] = [];
    const host = { bunVersion: '1.0.0', execPath: '/old/bin/bun', platform: platformOf('linux'), path: '' };
    const held = launch('pane', 'data:text/javascript,', {
        host,
        exit: (code) => { exited.push(code); },
        signals: { on: (event) => { signals.push(event); } },
        stdout: { write: (text) => { written.push(text); } },
    });
    await new Promise((resolve) => { setTimeout(resolve, 50); });
    assert.deepEqual(signals, ['SIGTERM']);
    assert.equal(written.length, 1);
    assert.deepEqual(exited, []);
    void held;
});

test('the launcher refuses a command on the injected stderr and exit', async () => {
    const written: string[] = [];
    const exited: number[] = [];
    const host = { bunVersion: '1.0.0', execPath: '/old/bin/bun', platform: platformOf('linux'), path: '' };
    await launch('command', 'data:text/javascript,', { host, argv: ['x'], exit: (code) => { exited.push(code); }, stderr: { write: (text) => { written.push(text); } } });
    assert.deepEqual(exited, [1]);
    assert.equal(written.length, 1);
});
