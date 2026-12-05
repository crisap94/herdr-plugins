import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { textOf, type Text } from '@stateforge-labs/session-ledger';
import { commandKind } from '#src/adapters/os/process-table.ts';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';
import { handOverLine, installOf, ownLine, runLine, runtimeOf, type Install } from '#src/host/install.mjs';
import { en } from '#src/i18n/en.ts';
import { dispatch, type Entries } from '../bin/dispatch.ts';
import { freshBinary, FROM_SOURCE, run, type Exit, type RunPorts } from '../bin/run.ts';
import { ensureDaemon } from '../bin/ensure-daemon.ts';
import { BINARY, build, runBuild, SOFT_FLAG, STAMP, type BuildPorts } from '../bin/build.ts';

const COMPILED_URL = 'file:///$bunfs/root/tab-recap';

function withPlugin<T>(version: string, body: (root: string) => Promise<T> | T): Promise<T> | T {
    const home = mkdtempSync(join(tmpdir(), 'tab-recap-compiled-install-'));
    const root = join(home, 'tab-recap');
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'bin'), { recursive: true });
    mkdirSync(join(home, 'packages', 'one', 'src'), { recursive: true });
    writeFileSync(join(root, 'herdr-plugin.toml'), `version = "${version}"\n`);
    writeFileSync(join(root, 'package.json'), '{}\n');
    writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(root, 'bin', 'compiled.ts'), 'export const b = 2;\n');
    writeFileSync(join(home, 'bun.lock'), '{}\n');
    writeFileSync(join(home, 'packages', 'one', 'package.json'), '{}\n');
    writeFileSync(join(home, 'packages', 'one', 'src', 'index.ts'), 'export const one = 1;\n');
    const clean = (): void => { rmSync(home, { recursive: true, force: true }); };
    try {
        const done = body(root);
        return done instanceof Promise ? done.finally(clean) : (clean(), done);
    } catch (error) {
        clean();
        throw error;
    }
}

const path = (value: string): FsPath => fsPathOf(value);
const words = (...values: readonly string[]): readonly Text[] => values.map((value) => textOf(value));
const compiledAt = (root: string): Install => installOf({ url: textOf(COMPILED_URL), execPath: path(join(root, 'dist', 'tab-recap')) });
const sourceAt = (root: string, bun: string): Install => installOf({ url: textOf(`file://${root}/src/host/install.mjs`), execPath: path(bun), root: path(root) });
const urlOf = (root: string): URL => pathToFileURL(`${root}/`);
const OLD_DAEMON_PATTERN = /daemon[\\/]launch(-desktop)?\.mjs/;

test('a process from source finds its checkout and a compiled one finds the parent of its binary\'s folder', () => {
    const source = installOf();
    assert.equal(source.mode, 'source');
    assert.ok(existsSync(join(source.root, 'herdr-plugin.toml')), source.root);
    assert.equal(source.execPath, process.execPath);
    assert.deepEqual(compiledAt('/h/plugins/x/tab-recap'), { mode: 'compiled', root: '/h/plugins/x/tab-recap', execPath: '/h/plugins/x/tab-recap/dist/tab-recap' });
});

test('a compiled process reads the plugin version from the manifest beside its binary', () => {
    withPlugin('7.6.5', (root) => {
        assert.equal(codeVersion(compiledAt(root).root), '7.6.5');
    });
});

test('the same install is started as its binary with launch, or as the Bun that ran the parent on the launcher', () => {
    const compiled = compiledAt('/p/tab-recap');
    const source = sourceAt('/p/tab-recap', '/b/bun');
    assert.deepEqual(ownLine(compiled, 'daemon'), { command: '/p/tab-recap/dist/tab-recap', args: ['launch', 'daemon', '/p/tab-recap/src/daemon/launch.mjs'] });
    assert.deepEqual(ownLine(compiled, 'column'), { command: '/p/tab-recap/dist/tab-recap', args: ['launch', 'column'] });
    assert.deepEqual(ownLine(compiled, 'command', words('configure')), { command: '/p/tab-recap/dist/tab-recap', args: ['configure'] });
    assert.deepEqual(ownLine(source, 'daemon'), { command: '/b/bun', args: ['/p/tab-recap/src/daemon/launch.mjs'] });
    assert.deepEqual(ownLine(source, 'column'), { command: '/b/bun', args: ['/p/tab-recap/src/pane/launch.mjs'] });
    assert.deepEqual(ownLine(source, 'setup'), { command: '/b/bun', args: ['/p/tab-recap/src/setup/launch.mjs'] });
    assert.deepEqual(ownLine(source, 'compact'), { command: '/b/bun', args: ['/p/tab-recap/src/compact/launch.mjs'] });
    assert.deepEqual(ownLine(source, 'command', words('compact')), { command: '/b/bun', args: ['/p/tab-recap/bin/tab-recap.mjs', 'compact'] });
});

test('the compiled daemon command line is one the daemon pattern of the versions before the binary matches, and the new pattern matches it too', () => {
    const line = ownLine(compiledAt('/p/tab-recap'), 'daemon');
    const command = [line.command, ...line.args].join(' ');
    assert.match(command, OLD_DAEMON_PATTERN);
    assert.equal(commandKind(textOf(command)), 'daemon');
    assert.equal(commandKind(textOf('/p/tab-recap/dist/tab-recap launch daemon')), 'daemon');
    assert.equal(commandKind(textOf('/p/tab-recap/dist/tab-recap launch column')), 'other');
});

test('another install is started through its run script on the Bun of the parent, or through its launcher when it has none', () => {
    const compiled = compiledAt('/p/tab-recap');
    const source = sourceAt('/p/tab-recap', '/b/bun');
    assert.deepEqual(runLine(urlOf('/n/tab-recap'), 'column', [], source), { command: '/b/bun', args: ['/n/tab-recap/bin/run.ts', 'launch', 'column'] });
    assert.deepEqual(runLine(urlOf('/n/tab-recap'), 'command', words('ensure'), compiled), { command: 'bun', args: ['/n/tab-recap/bin/run.ts', 'ensure'] });
    const launcher = path('/n/tab-recap/bin/tab-recap.mjs');
    assert.deepEqual(handOverLine(launcher, 'ensure', () => 'present', source), { command: '/b/bun', args: ['/n/tab-recap/bin/run.ts', 'ensure'] });
    assert.deepEqual(handOverLine(launcher, 'ensure', () => 'absent', compiled), { command: 'bun', args: [launcher, 'ensure'] });
    assert.deepEqual(handOverLine(launcher, 'ensure', () => 'absent', source), { command: '/b/bun', args: [launcher, 'ensure'] });
    assert.equal(runtimeOf(source), '/b/bun');
    assert.equal(runtimeOf(compiled), 'bun');
});

interface Ran {
    readonly spawned: { command: string; args: readonly string[] }[];
    readonly loaded: string[];
    readonly args: (readonly string[])[];
    readonly errors: string[];
    readonly ports: RunPorts;
}

function runPorts(exit: Exit = { code: 0, signal: null }): Ran {
    const spawned: { command: string; args: readonly string[] }[] = [];
    const loaded: string[] = [];
    const args: (readonly string[])[] = [];
    const errors: string[] = [];
    return {
        spawned, loaded, args, errors,
        ports: {
            spawn: (command, rest) => { spawned.push({ command, args: rest }); return Promise.resolve(exit); },
            load: (entry) => { loaded.push(entry); return Promise.resolve(undefined); },
            args: (rest) => { args.push(rest); },
            err: (line) => { errors.push(line); },
        },
    };
}

const WATCHED_PAST = new Date(Date.now() - 60_000);

async function withBinary<T>(version: string, body: (root: string) => Promise<T> | T): Promise<T> {
    return withPlugin(version, async (root) => {
        await build(root, compiler().ports);
        return body(root);
    });
}

test('the run script spawns the binary with its words when the stamp names the manifest version and no input is newer', async () => {
    await withBinary('3.1.0', async (root) => {
        const exit: Exit = { code: 7, signal: null };
        const made = runPorts(exit);
        assert.deepEqual(await run(['status', '--json'], root, {}, made.ports), exit);
        assert.deepEqual(made.spawned, [{ command: join(root, BINARY), args: ['status', '--json'] }]);
        assert.deepEqual(made.loaded, []);
        assert.equal(freshBinary(root, { [FROM_SOURCE]: '' }), join(root, BINARY));
    });
});

test('every other state of the binary runs the source: forced, no stamp, a stamp of another version, a newer file, a newer folder, a binary that cannot run', async () => {
    await withBinary('3.1.0', async (root) => {
        const fresh = (): string | null => freshBinary(root, {});
        assert.notEqual(fresh(), null);
        assert.equal(freshBinary(root, { [FROM_SOURCE]: '1' }), null, 'forced');
        const binary = join(root, BINARY);
        const stamped = readFileSync(join(root, STAMP), 'utf8');
        writeFileSync(join(root, STAMP), stamped.replace('version=3.1.0', 'version=3.0.0'));
        assert.equal(fresh(), null, 'another version');
        rmSync(join(root, STAMP));
        assert.equal(fresh(), null, 'no stamp');
        writeFileSync(join(root, STAMP), stamped);
        assert.notEqual(fresh(), null);
        utimesSync(binary, WATCHED_PAST, WATCHED_PAST);
        assert.equal(fresh(), null, 'a source newer than the binary');
        const now = new Date();
        utimesSync(binary, now, now);
        utimesSync(join(root, 'src'), new Date(now.getTime() + 60_000), new Date(now.getTime() + 60_000));
        assert.equal(fresh(), null, 'a folder that changed since: a file was added or removed');
        utimesSync(join(root, 'src'), WATCHED_PAST, WATCHED_PAST);
        assert.notEqual(fresh(), null);
        writeFileSync(binary, 'binary');
        chmodSync(binary, 0o644);
        assert.equal(fresh(), null, 'not executable');
    });
});

test('the source runs in this process: a word loads the commands launcher with the words, a launch kind loads its launcher with the rest', async () => {
    await withPlugin('3.1.0', async (root) => {
        const word = runPorts();
        assert.equal(await run(['status', 'x'], root, {}, word.ports), null);
        assert.deepEqual([word.loaded, word.args, word.spawned], [[join(root, 'bin', 'tab-recap.mjs')], [['status', 'x']], []]);
        const launch = runPorts();
        assert.equal(await run(['launch', 'column', 'extra'], root, {}, launch.ports), null);
        assert.deepEqual([launch.loaded, launch.args], [[join(root, 'src', 'pane', 'launch.mjs')], [['extra']]]);
    });
});

test('an unknown launch kind is a usage error that loads and spawns nothing, with or without a binary', async () => {
    await withBinary('3.1.0', async (root) => {
        const forced = runPorts();
        assert.deepEqual(await run(['launch', 'nope'], root, { [FROM_SOURCE]: '1' }, forced.ports), { code: 2, signal: null });
        assert.deepEqual(forced.errors, ['tab-recap: 2 — USAGE: tab-recap launch daemon|column|setup|compact']);
        assert.deepEqual([forced.loaded, forced.spawned], [[], []]);
        const bare = runPorts();
        assert.deepEqual(await run(['launch'], root, { [FROM_SOURCE]: '1' }, bare.ports), { code: 2, signal: null });
        assert.equal(bare.errors.length, 1);
    });
});

function entries(ran: string[]): Entries {
    const entry = (name: string) => (): Promise<unknown> => { ran.push(name); return Promise.resolve(); };
    return {
        kinds: { daemon: entry('daemon'), column: entry('column'), setup: entry('setup'), compact: entry('compact') },
        command: entry('command'),
        err: (line) => { ran.push(`err ${line}`); },
    };
}

test('the compiled entry loads the composition root of a launch kind and the command line for any other word', async () => {
    const ran: string[] = [];
    assert.equal(await dispatch(['launch', 'daemon'], entries(ran)), null);
    assert.equal(await dispatch(['launch', 'column'], entries(ran)), null);
    assert.equal(await dispatch(['launch', 'setup'], entries(ran)), null);
    assert.equal(await dispatch(['launch', 'compact'], entries(ran)), null);
    assert.equal(await dispatch(['compact', '--note', 'x'], entries(ran)), null);
    assert.equal(await dispatch(['column'], entries(ran)), null);
    assert.equal(await dispatch([], entries(ran)), null);
    assert.deepEqual(ran, ['daemon', 'column', 'setup', 'compact', 'command', 'command', 'command']);
});

test('an unknown launch kind is a usage error that loads nothing', async () => {
    const ran: string[] = [];
    assert.equal(await dispatch(['launch', 'toString'], entries(ran)), 2);
    assert.equal(await dispatch(['launch'], entries(ran)), 2);
    assert.deepEqual(ran, ['err tab-recap: 2 — USAGE: tab-recap launch daemon|column|setup|compact', 'err tab-recap: 2 — USAGE: tab-recap launch daemon|column|setup|compact']);
});

interface Compiles {
    readonly calls: string[];
    readonly errors: string[];
    readonly lines: string[];
    readonly ports: BuildPorts;
}

function compiler(fail: () => boolean = () => false): Compiles {
    const calls: string[] = [];
    const errors: string[] = [];
    const lines: string[] = [];
    return {
        calls,
        errors,
        lines,
        ports: {
            compile: (_entry, outfile) => {
                calls.push(outfile);
                if (fail()) {
                    return Promise.reject(new Error('the compiler broke'));
                }
                writeFileSync(outfile, 'binary');
                return Promise.resolve();
            },
            bunVersion: '1.4.4',
            pid: 321,
            err: (line) => { errors.push(line); },
            out: (line) => { lines.push(line); },
        },
    };
}

const stampOf = (root: string): string[] => readFileSync(join(root, STAMP), 'utf8').trimEnd().split('\n');

test('a build compiles beside the stamp, names the version and the Bun, and leaves no temporary file', async () => {
    await withPlugin('3.1.0', async (root) => {
        const made = compiler();
        assert.equal(await build(root, made.ports), 'compiled');
        assert.equal(readFileSync(join(root, BINARY), 'utf8'), 'binary');
        assert.ok((statSync(join(root, BINARY)).mode & 0o111) !== 0, 'executable');
        const [version, bun, fingerprint] = stampOf(root);
        assert.deepEqual([version, bun], ['version=3.1.0', 'bun=1.4.4']);
        assert.match(fingerprint ?? '', /^fingerprint=[0-9a-f]{64}$/);
        assert.deepEqual(made.calls, [`${join(root, BINARY)}.321.tmp`]);
        assert.equal(existsSync(`${join(root, BINARY)}.321.tmp`), false);
    });
});

test('a build over the same sources compiles nothing and leaves the binary newer than every source', async () => {
    await withPlugin('3.1.0', async (root) => {
        const made = compiler();
        await build(root, made.ports);
        const old = new Date(Date.now() - 3_600_000);
        utimesSync(join(root, BINARY), old, old);
        utimesSync(join(root, STAMP), old, old);
        assert.equal(await build(root, made.ports), 'current');
        assert.equal(made.calls.length, 1);
        assert.ok(statSync(join(root, BINARY)).mtimeMs > old.getTime() + 1_000);
        assert.ok(statSync(join(root, STAMP)).mtimeMs > old.getTime() + 1_000);
    });
});

test('a changed source, a new version or another Bun compiles again; a changed test or a node_modules file does not', async () => {
    await withPlugin('3.1.0', async (root) => {
        const made = compiler();
        await build(root, made.ports);
        mkdirSync(join(root, 'node_modules', 'x'), { recursive: true });
        writeFileSync(join(root, 'node_modules', 'x', 'index.js'), 'x');
        mkdirSync(join(root, 'test'), { recursive: true });
        writeFileSync(join(root, 'test', 'a.test.ts'), 'x');
        assert.equal(await build(root, made.ports), 'current');
        writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 2;\n');
        assert.equal(await build(root, made.ports), 'compiled');
        writeFileSync(join(root, 'herdr-plugin.toml'), 'version = "3.1.1"\n');
        assert.equal(await build(root, made.ports), 'compiled');
        assert.equal(stampOf(root)[0], 'version=3.1.1');
        assert.equal(await build(root, { ...made.ports, bunVersion: '1.4.5' }), 'compiled');
        assert.equal(stampOf(root)[1], 'bun=1.4.5');
        writeFileSync(join(root, '..', 'packages', 'one', 'src', 'index.ts'), 'export const one = 2;\n');
        assert.equal(await build(root, { ...made.ports, bunVersion: '1.4.5' }), 'compiled');
        assert.equal(made.calls.length, 5);
    });
});

test('a failed build removes the stamp, names the reason and leaves no temporary file', async () => {
    await withPlugin('3.1.0', async (root) => {
        let broken = false;
        const made = compiler(() => broken);
        await build(root, made.ports);
        assert.ok(existsSync(join(root, STAMP)));
        writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 3;\n');
        broken = true;
        assert.equal(await build(root, made.ports), 'failed');
        assert.equal(existsSync(join(root, STAMP)), false, 'no stamp: the run script runs the source');
        assert.equal(existsSync(`${join(root, BINARY)}.321.tmp`), false);
        assert.deepEqual(made.errors, ['tab-recap: build failed, running from source: the compiler broke']);
    });
});

test('a Bun older than the plugin needs compiles nothing, removes the binary and the stamp, says why and still exits 0', async () => {
    await withPlugin('3.1.0', async (root) => {
        const made = compiler();
        await build(root, made.ports);
        assert.ok(existsSync(join(root, STAMP)));
        const old = { ...made.ports, bunVersion: '1.0.0' };
        assert.equal(await build(root, old), 'skipped');
        assert.equal(existsSync(join(root, STAMP)), false);
        assert.equal(existsSync(join(root, BINARY)), false);
        assert.deepEqual(made.calls.length, 1);
        assert.deepEqual(made.errors, ['tab-recap: Bun 1.0.0 is older than 1.4.4, so nothing is compiled and the plugin runs from source']);
        assert.equal(await runBuild([], root, old), 0);
        assert.deepEqual(made.lines, []);
    });
});

test('a manifest with no version fails the build before compiling', async () => {
    await withPlugin('3.1.0', async (root) => {
        writeFileSync(join(root, 'herdr-plugin.toml'), 'id = "x"\n');
        const made = compiler();
        assert.equal(await build(root, made.ports), 'failed');
        assert.deepEqual(made.calls, []);
        assert.match(made.errors.join('\n'), /no version/);
    });
});

test('the soft build exits 0 when it fails, as an install needs; the plain build exits 1, as CI needs', async () => {
    await withPlugin('3.1.0', async (root) => {
        const broken = compiler(() => true);
        assert.equal(await runBuild([SOFT_FLAG], root, broken.ports), 0);
        assert.equal(await runBuild([], root, broken.ports), 1);
        assert.equal(broken.errors.length, 2);
        assert.deepEqual(broken.lines, []);
        const working = compiler();
        assert.equal(await runBuild([], root, working.ports), 0);
        assert.equal(await runBuild([SOFT_FLAG], root, working.ports), 0);
        assert.deepEqual(working.lines, [`tab-recap: binary compiled (${join(root, BINARY)})`, `tab-recap: binary is current (${join(root, BINARY)})`]);
    });
});

test('a compiled install starts the daemon as its own binary with launch daemon, from its plugin folder', async () => {
    await withPlugin('3.1.0', async (root) => {
        const compiled = compiledAt(root);
        const spawned: { command: string; args: readonly string[]; cwd: unknown }[] = [];
        const state = join(root, '..', 'state');
        const ensured = await ensureDaemon({
            root: state, line: ownLine(compiled, 'daemon'), mode: 'replace', host: 'terminal', env: { HOME: join(root, '..', 'home'), TAB_RECAP_SCOPE: 'off' }, markerRoots: [], wedged: 'quiet', makeRoot: true, markers: 'check', messages: en.cli,
            deps: { spawn: (command, args, options) => { spawned.push({ command, args, cwd: options.cwd }); return { pid: undefined, unref: (): void => undefined }; }, log: () => undefined },
        });
        assert.equal(ensured, 'started');
        assert.deepEqual(spawned, [{ command: join(root, 'dist', 'tab-recap'), args: ['launch', 'daemon', join(root, 'src', 'daemon', 'launch.mjs')], cwd: installOf().root }]);
    });
});
