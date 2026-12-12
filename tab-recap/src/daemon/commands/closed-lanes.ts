import { unwired, type CommandMaker } from './deps.ts';

export const makeClosedLanes: CommandMaker<'closedLanes'> = () => () => Promise.resolve(unwired());
