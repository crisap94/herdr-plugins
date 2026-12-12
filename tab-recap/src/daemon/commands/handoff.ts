import { unwired, type CommandMaker } from './deps.ts';

export const makeHandoff: CommandMaker<'handoff'> = () => () => Promise.resolve(unwired());
