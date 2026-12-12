import { unwired, type CommandMaker } from './deps.ts';

export const makePreviewHandoff: CommandMaker<'previewHandoff'> = () => () => Promise.resolve(unwired());
