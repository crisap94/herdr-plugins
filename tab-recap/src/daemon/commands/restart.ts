import { unwired, type CommandMaker } from './deps.ts';

export const makeRestart: CommandMaker<'restart'> = () => () => Promise.resolve(unwired());
