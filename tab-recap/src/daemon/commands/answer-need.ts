import { unwired, type CommandMaker } from './deps.ts';

export const makeAnswerNeed: CommandMaker<'answerNeed'> = () => () => Promise.resolve(unwired());
