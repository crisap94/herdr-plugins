import assert from 'node:assert/strict';
import { join } from 'node:path';

export const others = (files: readonly string[]): readonly string[] => files.filter((file) => file !== 'bin/tab-recap.mjs');

export const started = (args: readonly string[]): void => { assert.deepEqual(args, [join('src', 'daemon', 'launch.mjs')]); };
