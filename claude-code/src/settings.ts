import {
    brand,
    byteBudgetOf,
    cleanSections,
    countOf,
    instant,
    must,
    NO_SECTIONS,
    parseRestoreText,
    parseText,
    recapLanguageOfSetting,
    restoreTextOf,
    sectionsOfOpen,
    textOf,
    type ByteCount,
    type Clock,
    type Fact,
    type Locale,
    type RestoreFacts,
    type RestoreText,
    type Text,
    type Workplaces,
} from '@stateforge-labs/session-ledger';
import { guidanceOf } from '@stateforge-labs/recap-view';
import { GitWorkplaces } from '@stateforge-labs/workplaces-git';
import { FORBIDDEN_PATTERNS } from './forbidden-words.ts';

export type Environment = Readonly<Record<string, string | undefined>>;

export const SETTINGS = {
    stateDir: 'SESSION_LEDGER_STATE_DIR',
    language: 'SESSION_LEDGER_RECAP_LANG',
    locale: 'SESSION_LEDGER_LOCALE',
    effort: 'SESSION_LEDGER_EFFORT',
    model: 'SESSION_LEDGER_MODEL',
    timeoutMs: 'SESSION_LEDGER_TIMEOUT_MS',
    claudePolicyAck: 'SESSION_LEDGER_CLAUDE_POLICY_ACK',
} as const;

export const WRITER_MARKER = 'SESSION_LEDGER_WRITER';
export const WRITER_MARKER_VALUE = '1';
export const DEFAULT_TIMEOUT_MS = 180_000;
export const CONTEXT_BUDGET_BYTES = 9000;

const POSIX_LOCALE_KEYS = ['LC_ALL', 'LC_MESSAGES', 'LANG'] as const;

export const given = (env: Environment, key: string): string | undefined => {
    const found = env[key];
    return found === undefined || found.trim() === '' ? undefined : found;
};

function localeOf(env: Environment): Locale {
    const setting = given(env, SETTINGS.locale);
    if (setting === 'en' || setting === 'es') {
        return setting;
    }
    const posix = POSIX_LOCALE_KEYS.map((key) => given(env, key)).find((found) => found !== undefined) ?? '';
    return posix.toLowerCase().startsWith('es') ? 'es' : 'en';
}

export function languageOf(env: Environment): Text {
    const setting = given(env, SETTINGS.language);
    return must(parseText(recapLanguageOfSetting(setting === undefined ? undefined : must(parseText(setting)), localeOf(env))));
}

export const systemClock: Clock = { now: () => instant(Date.now()) };

export const gitWorkplaces = (clock: Clock): Workplaces => new GitWorkplaces(clock);

export const restoreBytes = (): ByteCount => brand<number, 'ByteCount'>(CONTEXT_BUDGET_BYTES);

export const restoreText = (facts: RestoreFacts): RestoreText => must(parseRestoreText(restoreTextOf(facts, byteBudgetOf(countOf(CONTEXT_BUDGET_BYTES)), FORBIDDEN_PATTERNS)));

const EMPTY = textOf('');

export function briefOf(open: readonly Fact[], lastRun: object | null): string {
    if (lastRun === null) {
        return '';
    }
    const sections = cleanSections(sectionsOfOpen(open), EMPTY, FORBIDDEN_PATTERNS);
    return JSON.stringify(sections) === JSON.stringify(NO_SECTIONS) ? '' : guidanceOf({ sections, web: null, note: null });
}
