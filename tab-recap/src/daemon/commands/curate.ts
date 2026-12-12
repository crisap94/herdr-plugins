import { unwired, type CommandMaker } from './deps.ts';

export const makeCurate: CommandMaker<'curate'> = () => () => Promise.resolve(unwired());
