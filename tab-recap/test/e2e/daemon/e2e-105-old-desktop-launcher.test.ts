import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const DAEMON = fileURLToPath(new URL('../../../src/daemon/', import.meta.url));
const LAUNCHER_SUFFIX = '.mjs';

const launchers = (): readonly string[] => readdirSync(DAEMON).filter((name) => name.endsWith(LAUNCHER_SUFFIX)).toSorted();
const sourceOf = (name: string): string => readFileSync(join(DAEMON, name), 'utf8');

test('the daemon folder holds two launchers: the one every starter runs and the one an old shell may still run', () => {
    assert.deepEqual(launchers(), ['launch-desktop.mjs', 'launch.mjs']);
});

test('an old shell that runs the desktop launcher starts the same daemon as the starters, so its lock is at the root', () => {
    const [desktop, shared] = launchers();
    assert.ok(desktop !== undefined && shared !== undefined);
    assert.equal(sourceOf(desktop), sourceOf(shared));
});

test('each launcher runs main.ts as the daemon and sets no environment of its own', () => {
    for (const name of launchers()) {
        const source = sourceOf(name);
        assert.match(source, /await launch\('daemon', new URL\('\.\/main\.ts', import\.meta\.url\)\.href\);/u, name);
        assert.doesNotMatch(source, /process\.env|TAB_RECAP_|HERDR_/u, name);
    }
});
