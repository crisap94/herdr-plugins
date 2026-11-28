import { rubricOf, rubricTextOf } from '@stateforge-labs/session-ledger';
import { TAB_WORDS } from './scope-words.ts';

export { partText, type Rubric, rubricText } from '@stateforge-labs/session-ledger';

export const RUBRIC_TEXT = rubricTextOf(TAB_WORDS);

export const RUBRIC = rubricOf(TAB_WORDS);
