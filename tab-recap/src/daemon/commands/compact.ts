import { unwired, type CommandMaker } from './deps.ts';

export const makeCompact: CommandMaker<'compact'> = () => () => Promise.resolve(unwired());
