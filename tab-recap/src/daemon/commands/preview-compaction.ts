import { unwired, type CommandMaker } from './deps.ts';

export const makePreviewCompaction: CommandMaker<'previewCompaction'> = () => () => Promise.resolve(unwired());
