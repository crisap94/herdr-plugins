import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codeVersion } from '#src/adapters/os/plugin-version.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { handOverLine, installOf, ownLine, runLine } from '#src/host/install.mjs';
import { en } from '#src/i18n/en.ts';
import { dispatch, type Entries } from '../bin/dispatch.ts';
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

test('a process from source finds its checkout and a compiled one finds the parent of its binary\'s folder', () => {
    const source = installOf();
    assert.equal(source.mode, 'source');
    assert.ok(existsSync(join(source.root, 'herdr-plugin.toml')), source.root);
    assert.equal(source.execPath, process.execPath);
    assert.deepEqual(installOf({ url: COMPILED_URL, execPath: '/h/plugins/x/tab-recap/dist/tab-recap' }), { mode: 'compiled', root: '/h/plugins/x/tab-recap', execPath: '/h/plugins/x/tab-recap/dist/tab-recap' });
});

test('a compiled process reads the plugin version from the manifest beside its binary', () => {
    withPlugin('7.6.5', (root) => {
        const compiled = installOf({ url: COMPILED_URL, execPath: join(root, 'dist', 'tab-recap') });
        assert.equal(codeVersion(fsPathOf(compiled.root)), '7.6.5');
    });
});

test('the same install is started as its binary with launch, or as the Bun that ran the parent on the launcher', () => {
    const compiled = installOf({ url: COMPILED_URL, execPath: '/p/tab-recap/dist/tab-recap' });
    const source = installOf({ url: 'file:///p/tab-recap/src/host/install.mjs', execPath: '/b/bun', root: '/p/tab-recap' });
    assert.deepEqual(ownLine(compiled, 'daemon'), { command: '/p/tab-recap/dist/tab-recap', args: ['launch', 'daemon'] });
    assert.deepEqual(ownLine(compiled, 'column'), { command: '/p/tab-recap/dist/tab-recap', args: ['launch', 'column'] });
    assert.deepEqual(ownLine(compiled, 'command', ['configure']), { command: '/p/tab-recap/dist/tab-recap', args: ['configure'] });
    assert.deepEqual(ownLine(source, 'daemon'), { command: '/b/bun', args: ['/p/tab-recap/src/daemon/launch.mjs'] });
    assert.deepEqual(ownLine(source, 'column'), { command: '/b/bun', args: ['/p/tab-recap/src/pane/launch.mjs'] });
    assert.deepEqual(ownLine(source, 'setup'), { command: '/b/bun', args: ['/p/tab-recap/src/setup/launch.mjs'] });
    assert.deepEqual(ownLine(source, 'compact'), { command: '/b/bun', args: ['/p/tab-recap/src/compact/launch.mjs'] });
    assert.deepEqual(ownLine(source, 'command', ['compact']), { command: '/b/bun', args: ['/p/tab-recap/bin/tab-recap.mjs', 'compact'] });
});

test('another install is started through its run script, or through its launcher when it has none', () => {
    assert.deepEqual(runLine('/n/tab-recap', 'column'), { command: '/bin/sh', args: ['/n/tab-recap/bin/run', 'launch', 'column'] });
    assert.deepEqual(runLine('/n/tab-recap', 'command', ['ensure']), { command: '/bin/sh', args: ['/n/tab-recap/bin/run', 'ensure'] });
    const launcher = '/n/tab-recap/bin/tab-recap.mjs';
    assert.deepEqual(handOverLine(launcher, 'ensure', () => true), { command: '/bin/sh', args: ['/n/tab-recap/bin/run', 'ensure'] });
    assert.deepEqual(handOverLine(launcher, 'ensure', () => false), { command: 'bun', args: [launcher, 'ensure'] });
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
        const compiled = installOf({ url: COMPILED_URL, execPath: join(root, 'dist', 'tab-recap') });
        const spawned: { command: string; args: readonly string[]; cwd: unknown }[] = [];
        const state = join(root, '..', 'state');
        const ensured = await ensureDaemon({
            root: state, line: ownLine(compiled, 'daemon'), mode: 'replace', host: 'terminal', env: { HOME: join(root, '..', 'home'), TAB_RECAP_SCOPE: 'off' }, markerRoots: [], wedged: 'quiet', makeRoot: true, markers: 'check', messages: en.cli,
            deps: { spawn: (command, args, options) => { spawned.push({ command, args, cwd: options.cwd }); return { pid: undefined, unref: (): void => undefined }; }, log: () => undefined },
        });
        assert.equal(ensured, 'started');
        assert.deepEqual(spawned, [{ command: join(root, 'dist', 'tab-recap'), args: ['launch', 'daemon'], cwd: installOf().root }]);
    });
});
