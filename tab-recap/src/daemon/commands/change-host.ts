import { unwired, type CommandMaker } from './deps.ts';

export const makeChangeHost: CommandMaker<'changeHost'> = () => () => Promise.resolve(unwired());
