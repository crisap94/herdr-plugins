import { unwired, type CommandMaker } from './deps.ts';

export const makeReplyToNeed: CommandMaker<'replyToNeed'> = () => () => Promise.resolve(unwired());
