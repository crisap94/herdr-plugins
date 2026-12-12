import { unwired, type CommandMaker } from './deps.ts';

export const makeOpenView: CommandMaker<'openView'> = () => () => Promise.resolve(unwired());
