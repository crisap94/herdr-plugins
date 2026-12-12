import { unwired, type CommandMaker } from './deps.ts';

export const makeHosts: CommandMaker<'hosts'> = () => () => Promise.resolve(unwired());
