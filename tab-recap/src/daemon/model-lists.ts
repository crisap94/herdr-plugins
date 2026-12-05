import { homedir } from 'node:os';
import { duration, textOf, type Text } from '@stateforge-labs/session-ledger';
import { codexModelsFile, modelListsAt, OpencodeModelFile } from '#src/adapters/capability/model-lists.ts';
import type { ModelListFile, ModelLister, ModelLists } from '#src/ports/model-lists.ts';
import type { Cancel, Timers } from '#src/ports/timers.ts';
import { refreshModels, type Refreshed } from '#src/recap/application/model-refresh.ts';
import { fsPathOf, type FsPath } from '#src/recap/domain/fs-path.ts';

export const MODEL_REFRESH_FIRST = duration(60_000);
export const MODEL_REFRESH_EVERY = duration(6 * 3_600_000);

const lineOf = (outcome: Refreshed): Text => {
    if (outcome.kind === 'kept') {
        return textOf(`opencode models: ${outcome.count} kept`);
    }
    return textOf(outcome.kind === 'empty' ? 'opencode models: the list came back empty, the cached one stays' : `opencode models: not refreshed (${outcome.why.why})`);
};

export function startModelRefresh(timers: Timers, lister: ModelLister, file: ModelListFile, log: (line: Text) => void): Cancel {
    let running: Promise<Text> | null = null;
    const once = (): void => {
        if (running !== null) {
            return;
        }
        running = refreshModels(lister, file)
            .then((outcome) => lineOf(outcome), () => textOf('opencode models: not refreshed (failed)'))
            .then((line) => { log(line); return line; })
            .finally(() => { running = null; });
    };
    const first = timers.after(MODEL_REFRESH_FIRST, once);
    const every = timers.every(MODEL_REFRESH_EVERY, once);
    return (): void => { first(); every(); };
}

export const modelListFileIn = (stateDir: FsPath): ModelListFile => new OpencodeModelFile(stateDir);

export const homeOf = (env: NodeJS.ProcessEnv): FsPath => fsPathOf(env['HOME']?.trim() || homedir());

export const modelListsNow = (stateDir: FsPath, env: NodeJS.ProcessEnv = process.env, home: FsPath = homeOf(env)): ModelLists =>
    modelListsAt(codexModelsFile(env, home), modelListFileIn(stateDir));
