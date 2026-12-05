import { mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';

const within = (path: string, folder: string): boolean => {
    const full = resolve(path);
    return full === folder || full.startsWith(`${folder}${sep}`);
};

const unset = (value: string | undefined): boolean => value === undefined || value === '';

const made: string[] = [];

process.once('exit', () => { made.forEach((folder) => { rmSync(folder, { recursive: true, force: true }); }); });

const fresh = (tag: string): string => {
    const folder = mkdtempSync(join(tmpdir(), `tab-recap-test-${tag}-`));
    made.push(folder);
    return folder;
};

const movedOff = (env: NodeJS.ProcessEnv, key: string, folder: string): void => {
    const value = env[key];
    if (value !== undefined && !unset(value) && within(value, folder)) {
        env[key] = fresh(key === 'HERDR_PLUGIN_CONFIG_DIR' ? 'config' : 'state');
    }
};

const isOwners = (env: NodeJS.ProcessEnv, home: string): boolean => unset(env['HOME']) || resolve(env['HOME'] ?? '') === resolve(home);

export function keepOffOwnersState(env: NodeJS.ProcessEnv, home: string): void {
    const state = join(home, '.local', 'state', 'herdr');
    movedOff(env, 'TAB_RECAP_STATE', state);
    movedOff(env, 'HERDR_PLUGIN_STATE_DIR', state);
    movedOff(env, 'HERDR_PLUGIN_CONFIG_DIR', join(home, '.config', 'herdr'));
    if (!isOwners(env, home)) {
        return;
    }
    if (unset(env['TAB_RECAP_STATE']) && unset(env['HERDR_PLUGIN_STATE_DIR'])) {
        env['HERDR_PLUGIN_STATE_DIR'] = fresh('state');
    }
    if (unset(env['HERDR_PLUGIN_CONFIG_DIR'])) {
        env['HERDR_PLUGIN_CONFIG_DIR'] = fresh('config');
    }
}

export function ownSwappedEnvironment(env: NodeJS.ProcessEnv): void {
    const home = env['HOME'];
    if (home === undefined || home === '' || resolve(home) === resolve(homedir())) {
        throw new Error("an in-process command needs its own HOME, never the owner's");
    }
    keepOffOwnersState(env, homedir());
}

keepOffOwnersState(process.env, homedir());

if (unset(process.env['TAB_RECAP_CODEX_MODELS'])) {
    process.env['TAB_RECAP_CODEX_MODELS'] = join(fresh('codex'), 'models_cache.json');
}
