import { forbiddenPatternsOf, textOf } from '@stateforge-labs/session-ledger';

export const FORBIDDEN_WORDS = ['recaps?', 'plugins?', 'herdr', 'tabs?'].map(textOf);
export const FORBIDDEN_PHRASES = ['tab-recap', 'recap column'].map(textOf);

export const FORBIDDEN_PATTERNS = forbiddenPatternsOf({ words: FORBIDDEN_WORDS, phrases: FORBIDDEN_PHRASES });

export const FORBIDDEN = FORBIDDEN_PATTERNS.word;
