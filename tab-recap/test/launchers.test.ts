import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { bunHost } from '../src/host/bun-host.mjs';
import type { Host } from '../src/host/bun-host.mjs';
import { launched, stayingPane } from '#test/support/launch-host.ts';

const ROOT = join(import.meta.dirname, '..');
const OLD: Host = { bunVersion: '1.0.0', execPath: '/old/bin/bun', platform: 'macos', path: '' };
const NEW = { ...OLD, bunVersion: '1.4.4' };

test('a supported host loads the entry, whatever the kind, without a word of its own', async () => {
    for (const kind of ['daemon', 'pane', 'command'] as const) {
        const done = await launched(kind, NEW);
        assert.deepEqual([done.status, done.out, done.err], [0, 'entry ran\n', ''], kind);
    }
});

test('an unsupported host stops a command: stderr, exit 1, the entry never loaded', async () => {
    const done = await launched('command', OLD, ['refresh']);
    assert.equal(done.status, 1);
    assert.match(done.err, /needs Bun >= 1\.4\.4, but this is 1\.0\.0 \(\/old\/bin\/bun\)/);
    assert.match(done.err, /brew install oven-sh\/bun\/bun[\s\S]*herdr server stop[\s\S]*launchctl setenv PATH/, 'the macOS steps');
    assert.doesNotMatch(done.err, /\n\s+at /, 'no stack trace');
    assert.doesNotMatch(done.out, /entry ran/);
});

test('`status` goes on: it loads the entry and reports itself', async () => {
    const done = await launched('command', OLD, ['status']);
    assert.deepEqual([done.status, done.out, done.err], [0, 'entry ran\n', '']);
});

test('an unsupported host stops the daemon with one dated line in its log and exit 1', async () => {
    const done = await launched('daemon', { ...OLD, platform: 'linux' });
    assert.equal(done.status, 1);
    assert.match(done.err, /^\d{4}-\d\d-\d\dT[\d:.]+Z tab-recap needs Bun >= 1\.4\.4, but this is 1\.0\.0/);
    assert.match(done.err, /curl -fsSL https:\/\/bun\.sh\/install \| bash · mise use -g bun@latest/, 'the Linux steps');
    assert.doesNotMatch(done.out, /entry ran/);
});

test('the refusal follows the interface language', async () => {
    assert.match((await launched('command', OLD, [], 'es')).err, /necesita Bun >= 1\.4\.4, pero este es 1\.0\.0/);
});

test('a pane shows the refusal and stays until SIGTERM, then leaves quietly', async () => {
    const pane = stayingPane(OLD);
    try {
        await pane.until('herdr server stop');
        assert.match(pane.out(), /needs Bun >= 1\.4\.4, but this is 1\.0\.0/);
        assert.match(pane.out(), /\r\n/, 'drawn for a terminal');
        assert.deepEqual(pane.exits(), [], 'it stays');
        assert.doesNotMatch(pane.out(), /entry ran/);
        pane.terminate();
        assert.deepEqual(pane.exits(), [0]);
    } finally {
        pane.close();
    }
});

const LAUNCHERS = ['bin/tab-recap.mjs', 'src/setup/launch.mjs', 'src/compact/launch.mjs', 'src/daemon/launch.mjs'];

test('the four launchers share one shape: plain JavaScript, no static import of a .ts, one launch() call', () => {
    for (const file of LAUNCHERS) {
        const source = readFileSync(join(ROOT, file), 'utf8');
        assert.doesNotMatch(source, /^\s*import\b[^\n]*\.ts['"]/m, `${file} imports no TypeScript statically`);
        assert.doesNotMatch(source, /:\s*(string|number|boolean)\b|\bas\s+\w+|\binterface\b/, `${file} has no TypeScript syntax`);
        assert.match(source, /^import \{ launch \} from '[./a-z]*host\/launch\.mjs';$/m, file);
        assert.match(source, /^await launch\('(pane|daemon|command)', new URL\('\.\/(main|tab-recap)\.ts', import\.meta\.url\)\.href\);$/m, file);
    }
});

test('a launcher on this Bun\'s own host loads its entry', async () => {
    const done = await launched('command', bunHost());
    assert.deepEqual([done.status, done.out, done.err], [0, 'entry ran\n', '']);
});

test('every bun command of the manifest is a launcher', () => {
    const manifest = readFileSync(join(ROOT, 'herdr-plugin.toml'), 'utf8');
    const commands = [...manifest.matchAll(/^command = \["bun", "([^"]+\.mjs)"/gm)].map((found) => found[1]);
    assert.ok(commands.length >= 14, 'the actions, the startup, the event and the panes');
    for (const file of commands) {
        assert.ok([...LAUNCHERS, 'src/pane/launch.mjs'].includes(file ?? ''), `${file} is a launcher`);
    }
    assert.deepEqual(new Set(commands.filter((file) => file !== 'bin/tab-recap.mjs')), new Set(['src/pane/launch.mjs', 'src/setup/launch.mjs', 'src/compact/launch.mjs']));
    assert.doesNotMatch(manifest, /platforms = .*windows/, 'Windows is not declared');
});

test('the daemon is started through its launcher', () => {
    assert.match(readFileSync(join(ROOT, 'bin', 'cli-actions.ts'), 'utf8'), /launcher: join\(root, 'src', 'daemon', 'launch\.mjs'\)/);
    assert.match(readFileSync(join(ROOT, 'bin', 'ensure-scope.ts'), 'utf8'), /deps\.scope\(\{ command: textOf\(process\.execPath\), args: \[textOf\(launch\.launcher\)\] \}/);
    assert.match(readFileSync(join(ROOT, 'package.json'), 'utf8'), /bun src\/daemon\/launch\.mjs/);
});
