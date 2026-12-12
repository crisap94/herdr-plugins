import { unwired, type CommandMaker } from './deps.ts';

export const makeToggleColumn: CommandMaker<'toggleColumn'> = () => () => Promise.resolve(unwired());
