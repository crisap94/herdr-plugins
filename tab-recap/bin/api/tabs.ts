import type { GroupRun } from './fallback.ts';

export const run: GroupRun = (call) => call.legacy();
