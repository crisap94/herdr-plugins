import { unwired, type CommandMaker } from './deps.ts';

export const makeDaemon: CommandMaker<'daemon'> = () => () => Promise.resolve(unwired());
