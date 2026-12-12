import { unwired, type CommandMaker } from './deps.ts';

export const makeOpenSettingsEditor: CommandMaker<'openSettingsEditor'> = () => () => Promise.resolve(unwired());
