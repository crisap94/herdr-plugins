import { unwired, type CommandMaker } from './deps.ts';

export const makeRefresh: CommandMaker<'refresh'> = () => () => Promise.resolve(unwired());
