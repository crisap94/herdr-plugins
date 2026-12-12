import { unwired, type CommandMaker } from './deps.ts';

export const makeSettings: CommandMaker<'settings'> = () => () => Promise.resolve(unwired());
