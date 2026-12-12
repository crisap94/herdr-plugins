import { unwired, type CommandMaker } from './deps.ts';

export const makeHandoffById: CommandMaker<'handoffById'> = () => () => Promise.resolve(unwired());
