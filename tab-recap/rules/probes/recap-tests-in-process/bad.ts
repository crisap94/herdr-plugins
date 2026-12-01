import { spawnSync } from 'node:child_process';

export const ran = spawnSync('true').status;
