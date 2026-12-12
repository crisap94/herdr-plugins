import { unwired, type CommandMaker } from './deps.ts';

export const makeSaveSettings: CommandMaker<'saveSettings'> = () => () => Promise.resolve(unwired());
