import { unwired, type CommandMaker } from './deps.ts';

export const makeCompaction: CommandMaker<'compaction'> = () => () => Promise.resolve(unwired());
