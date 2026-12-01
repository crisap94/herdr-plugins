import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DEFAULT_STATE, ENV, PATHS } from 'herdr-desktop-mods/tab-recap/contract';
import { API_FILE, INDEX_FILE, OPEN_MARKER_PREFIX } from '#src/adapters/desktop/constants.ts';
import { configOf } from '#src/daemon/config-of.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { readerOf } from '#test/fakes/environment.ts';
import { desktopEnvOf, desktopRootsOf } from '../../../bin/desktop-roots.ts';
import { home, reset, STATE_DIR, world } from '../../gui/support/herdr.ts';
import { loadGui } from '../../gui/support/register.ts';

interface Resolved {
    readonly bin: string;
    readonly dir: string;
}

interface ModCommands {
    readonly resolve: () => Promise<Resolved>;
}

type Env = Readonly<Record<string, string | undefined>>;

const HOME = fsPathOf(home());

const daemonGuiTree = (env: Env): string => join(configOf(readerOf(env), HOME).guiDirectory(), PATHS.gui);

const desktopStarterEnv = (env: Env): Env => {
    const roots = desktopRootsOf(env, () => configOf(readerOf(env), HOME).stateDirectory());
    return desktopEnvOf(env, roots);
};

test('with TAB_RECAP_STATE unset, the mod reads the GUI tree the daemon writes, whichever starter started it', async () => {
    reset();
    world.env.delete(ENV.state);
    const mod = await loadGui<ModCommands>('commands.js');
    const { dir } = await mod.resolve();
    assert.equal(dir, join(home(), DEFAULT_STATE, PATHS.gui));
    assert.equal(daemonGuiTree({}), dir, 'a daemon the herdr startup or a plugin action started');
    assert.equal(daemonGuiTree(desktopStarterEnv({})), dir, 'a daemon tab-recap-desktop started for the mod');
});

test('with TAB_RECAP_STATE set for herdr-app, the daemon tab-recap-desktop starts writes the tree the mod reads', () => {
    assert.equal(daemonGuiTree(desktopStarterEnv({ [ENV.state]: STATE_DIR })), join(STATE_DIR, PATHS.gui));
});

test('the mod and the daemon name the index, the API file and the open markers alike', () => {
    assert.deepEqual([PATHS.index, PATHS.api, PATHS.marker], [INDEX_FILE, API_FILE, OPEN_MARKER_PREFIX]);
});
