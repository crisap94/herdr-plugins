import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { ENV, PATHS } from 'herdr-desktop-mods/tab-recap/contract';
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

test('with TAB_RECAP_STATE set for herdr-app, the mod reads the tree the daemon tab-recap-desktop starts writes', async () => {
    reset();
    world.env.set(ENV.state, STATE_DIR);
    const mod = await loadGui<ModCommands>('commands.js');
    const { dir } = await mod.resolve();
    assert.equal(dir, join(STATE_DIR, PATHS.gui));
    assert.equal(daemonGuiTree(desktopStarterEnv({ [ENV.state]: STATE_DIR })), dir);
});
