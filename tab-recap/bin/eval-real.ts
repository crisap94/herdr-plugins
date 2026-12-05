import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRuntime } from '@stateforge-labs/harness-adapters/runtime';
import { isUnknown, must, parseText, type Text } from '@stateforge-labs/session-ledger';
import { GitWorkplaces } from '@stateforge-labs/workplaces-git';
import { mintFactId } from '#src/adapters/db/ledger-rows.ts';
import { repositoryOf } from '#src/adapters/eval/out-dir.ts';
import { AUTO_PATH_KINDS, PathHarnessDirectory } from '#src/adapters/harness/on-path.ts';
import { SystemClock } from '#src/adapters/os/system-clock.ts';
import { availableIn, enumeratorFor, summarizerFor } from '#src/daemon/backends.ts';
import { loadSettings, stateDirectory } from '#src/daemon/config.ts';
import { fsPathOf, parseFsPath } from '#src/recap/domain/fs-path.ts';
import type { EvalWorld, RecallWorld } from './eval-world.ts';

const PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const commitOf = (root: string): Text => must(parseText(spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim() || 'unknown'));

const logLine = (line: Text): void => { console.error(`${new Date().toISOString()} ${line}`); };

export function realWorld(): EvalWorld {
    const config = loadSettings();
    const repository = repositoryOf(fsPathOf(PLUGIN_ROOT)) ?? fsPathOf(PLUGIN_ROOT);
    return {
        runtime: createRuntime(), clock: new SystemClock(), commit: commitOf(repository), home: must(parseFsPath(process.env['HOME'] ?? '/')), state: must(parseFsPath(stateDirectory())), repository,
        acknowledgement: config.claudePolicyAck === 'on' ? 'acknowledged' : 'unacknowledged', log: logLine, print: (line) => { console.log(line); }, mint: mintFactId,
    };
}

export async function realRecallWorld(): Promise<RecallWorld> {
    const world = realWorld();
    const config = loadSettings();
    const found = await new PathHarnessDirectory(AUTO_PATH_KINDS).available();
    const available = availableIn(isUnknown(found) ? [] : found.ids);
    return {
        ...world, writerIn: (work) => summarizerFor(config, available, work, world.runtime), enumeratorIn: (work) => enumeratorFor(config, available, work, world.runtime), pipeline: config.pipeline,
        repos: new GitWorkplaces(new SystemClock()), language: must(parseText(config.recapLanguage)),
    };
}
