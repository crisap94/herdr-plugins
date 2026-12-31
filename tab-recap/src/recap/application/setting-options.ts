import { BACKEND_IDS, COMPACTABLE, KINDS_DEFAULT, countOf, hasModel, HINT_MAX, HINT_MIN, MINIMUM_MAX, MINIMUM_MIN, textOf, windowOf } from '@stateforge-labs/session-ledger';
import type { BackendChoice, BackendId, Count, Text } from '@stateforge-labs/session-ledger';
import type { ModelLists } from '#src/ports/model-lists.ts';
import type { Catalog } from '#src/i18n/messages.ts';
import type { ExtraLanguage } from '#src/i18n/option-words.ts';
import type { DeciderBy, DeciderSetting } from '#src/recap/domain/job.ts';
import { SCREEN_KINDS } from '#src/recap/domain/policy.ts';
import type { Draft, FieldId } from './setup-state.ts';

export type { ModelLists, ModelPick } from '#src/ports/model-lists.ts';

export type ChoiceKind = 'choice' | 'multi' | 'number' | 'text';

export type Fit = 'fits' | 'refused';

export type Labels = ReadonlyMap<Text, Text>;

export interface Choices {
    readonly kind: ChoiceKind;
    readonly options: readonly Text[];
    readonly labels: Labels;
    readonly free: ((value: Text) => Fit) | null;
}

export type OptionCatalog = Pick<Catalog, 'locale' | 'setup'>;

const EXTRA_LANGUAGES: readonly ExtraLanguage[] = ['French', 'German', 'Portuguese', 'Italian', 'Japanese', 'Chinese', 'Korean', 'Russian', 'Dutch'];

export const LANGUAGE_CHOICES: readonly Text[] = [textOf('ui'), textOf('en'), textOf('es'), ...EXTRA_LANGUAGES.map((name) => textOf(name))];

export const WINDOW_CHOICES: readonly Text[] = ['', '200000', '400000', '1000000'].map((size) => textOf(size));

const EMPTY = textOf('');
const FITS: Fit = 'fits';
const REFUSED: Fit = 'refused';
const WHOLE = /^\d+$/;

function percentIn(value: Text, low: Count, high: Count): Fit {
    const word = value.trim().replace(/%$/, '');
    const percent = Number(word);
    return WHOLE.test(word) && percent >= low && percent <= high ? FITS : REFUSED;
}

const hintFits = (value: Text): Fit => (value.trim().toLowerCase() === 'off' ? FITS : percentIn(value, countOf(HINT_MIN), countOf(HINT_MAX)));

const shareFits = (value: Text): Fit => percentIn(value, countOf(MINIMUM_MIN), countOf(MINIMUM_MAX));

const windowFits = (value: Text): Fit => (windowOf(value) === null ? REFUSED : FITS);

const languageFits = (value: Text): Fit => (value.trim() === '' ? REFUSED : FITS);

export const modelHarnessOf = (backend: BackendChoice | DeciderBy): BackendId | null => BACKEND_IDS.find((id) => id === backend && hasModel(id)) ?? null;

export const jobHarnessOf = (draft: Draft, by: DeciderBy): BackendId | null => modelHarnessOf(by === 'recap' ? draft.backend : by);

function modelChoices(harness: BackendId | null, lists: ModelLists, blank: Text): Choices {
    if (harness === null) {
        return { kind: 'choice', options: [EMPTY], labels: new Map([[EMPTY, blank]]), free: null };
    }
    const list = lists[harness] ?? [];
    const named = list.filter((pick) => pick.name !== pick.slug).map((pick): readonly [Text, Text] => [pick.slug, pick.name]);
    return { kind: 'choice', options: [EMPTY, ...list.map((pick) => pick.slug)], labels: new Map([[EMPTY, blank], ...named]), free: null };
}

const ownModel = (harness: BackendId | null, catalog: OptionCatalog): Text => (harness === null ? catalog.setup.options.noModelList : catalog.setup.options.harnessDefault(textOf(harness)));

export const recapModelChoices = (harness: BackendId | null, lists: ModelLists, catalog: OptionCatalog): Choices => modelChoices(harness, lists, ownModel(harness, catalog));

const JOBS: Readonly<Partial<Record<FieldId, (draft: Draft) => DeciderSetting>>> = {
    compactModel: (draft) => draft.compact,
    judgeModel: (draft) => draft.judge,
    curateModel: (draft) => draft.curate,
    decideModel: (draft) => draft.decide,
};

function jobModelChoices(draft: Draft, job: DeciderSetting, lists: ModelLists, catalog: OptionCatalog): Choices {
    const harness = jobHarnessOf(draft, job.by);
    return modelChoices(harness, lists, job.by === 'recap' ? catalog.setup.compactModelSame : ownModel(harness, catalog));
}

const multi = (options: readonly Text[], labels: Labels): Choices => ({ kind: 'multi', options, labels, free: null });

const numberOf = (free: (value: Text) => Fit): Choices => ({ kind: 'number', options: [], labels: new Map(), free });

function languageLabels(catalog: OptionCatalog): Labels {
    const { setup } = catalog;
    return new Map([
        [textOf('ui'), setup.sameAsInterface(setup.languageNames[catalog.locale])],
        [textOf('en'), setup.languageNames.en],
        [textOf('es'), setup.languageNames.es],
        ...EXTRA_LANGUAGES.map((name): readonly [Text, Text] => [textOf(name), setup.options.languages[name]]),
    ]);
}

const PLAIN: Readonly<Partial<Record<FieldId, (catalog: OptionCatalog) => Choices>>> = {
    compactTarget: (catalog): Choices => multi([textOf('focused'), textOf('all'), ...COMPACTABLE.map((kind) => textOf(kind))], new Map([[textOf('focused'), catalog.setup.options.targetFocused], [textOf('all'), catalog.setup.options.targetAll]])),
    screenAgents: (catalog): Choices => multi([textOf('all'), ...SCREEN_KINDS], new Map([[textOf('all'), catalog.setup.screenAll]])),
    recapLanguage: (catalog): Choices => ({ kind: 'choice', options: LANGUAGE_CHOICES, labels: languageLabels(catalog), free: languageFits }),
    contextWindow: (catalog): Choices => ({ kind: 'choice', options: WINDOW_CHOICES, labels: new Map([[EMPTY, catalog.setup.contextWindowDetected]]), free: windowFits }),
    compactHint: (): Choices => numberOf(hintFits),
    autocompactAt: (): Choices => numberOf(shareFits),
};

export function choicesOf(draft: Draft, field: FieldId, lists: ModelLists, catalog: OptionCatalog): Choices | null {
    const job = JOBS[field];
    if (job !== undefined) {
        return jobModelChoices(draft, job(draft), lists, catalog);
    }
    return PLAIN[field]?.(catalog) ?? null;
}

export const partsOf = (value: Text): readonly Text[] => value.toLowerCase().split(/[\s,]+/).filter((part) => part !== '').map((part) => textOf(part));

export const isOption = (choices: Choices, value: Text): Fit => {
    const listed = choices.kind === 'multi' ? partsOf(value).every((part) => choices.options.includes(part)) : choices.options.includes(value);
    return listed ? FITS : REFUSED;
};

export function fitOf(choices: Choices, value: Text, current: Text): Fit {
    if (value === current || isOption(choices, value) === FITS) {
        return FITS;
    }
    return choices.kind === 'multi' || choices.free === null ? REFUSED : choices.free(value);
}

export const labelOf = (choices: Choices, value: Text): Text => choices.labels.get(value) ?? value;

export interface ExtraSetting {
    readonly id: Text;
    readonly env: Text;
    readonly kind: Extract<ChoiceKind, 'choice' | 'text' | 'number'>;
    readonly options: readonly Text[];
    readonly fallback: Text;
}

const CHOICE_SETS = {
    switch: ['on', 'off'],
    feed: ['', 'on', 'off'],
    once: ['off', 'once'],
    answer: ['text', 'schema'],
    pipeline: ['one', 'enumerate', 'enumerate+gates', 'full'],
    pacing: ['smart', 'turn'],
    glow: ['auto', 'on', 'off'],
    coverage: ['auto', 'jev', 'decider'],
    effort: ['', 'low', 'medium', 'high', 'default'],
    review: ['', 'recap', 'auto', ...BACKEND_IDS, 'off'],
    engineMode: ['local', 'remote'],
    endpointProtocol: ['openai', 'anthropic'],
} as const;

const EXTRA_SPECS = {
    TAB_RECAP_HOOKS: ['switch', 'on'], TAB_RECAP_HOOKS_RESTORE: ['switch', 'on'], TAB_RECAP_HOOKS_FEED: ['feed', ''], TAB_RECAP_AGENT_TOOLS: ['switch', 'off'],
    TAB_RECAP_SELF_ROLL: ['switch', 'on'], TAB_RECAP_VIEW_SERVER: ['switch', 'on'], TAB_RECAP_TIMING_EVENTS: ['switch', 'on'],
    TAB_RECAP_SESSION_SHARE: ['switch', 'on'], TAB_RECAP_SESSION_SCOPES: ['switch', 'on'], TAB_RECAP_CLAUDE_POLICY_ACK: ['switch', 'off'],
    TAB_RECAP_HANDOFF_REQUESTS: ['switch', 'off'], TAB_RECAP_CUSTOM_CMD: ['text', ''],
    TAB_RECAP_WRITER_PRUNE: ['switch', 'off'], TAB_RECAP_WRITER_KEEP_NEWEST: ['number', '10'], TAB_RECAP_WRITER_NEXT_HOURS: ['number', '24'],
    TAB_RECAP_WRITER_CLOSE_EVIDENCE: ['switch', 'off'], TAB_RECAP_WRITER_ANSWER: ['answer', 'text'], TAB_RECAP_PIPELINE: ['pipeline', 'one'],
    TAB_RECAP_RECONCILE_EVERY: ['number', '8'], TAB_RECAP_RUN_DEBOUNCE_MS: ['number', '0'], TAB_RECAP_RUN_PACING: ['pacing', 'smart'],
    TAB_RECAP_RUN_QUIET_MS: ['number', '45000'], TAB_RECAP_RUN_MAX_WAIT_MS: ['number', '1200000'], TAB_RECAP_TIMEOUT_MS: ['number', '180000'],
    TAB_RECAP_KEEP_INPUT_DAYS: ['number', '14'], TAB_RECAP_KEEP_BRIEF_DAYS: ['number', '14'], TAB_RECAP_KEEP_DAYS: ['number', '30'], TAB_RECAP_CLOSED_LANE_DAYS: ['number', '14'],
    TAB_RECAP_AUTOCOMPACT_CEILING_OVERRIDES_CHECK: ['switch', 'on'], TAB_RECAP_AUTOCOMPACT_COVERAGE_BACKOFF_MS: ['number', '0'],
    TAB_RECAP_AUTOCOMPACT_CEILING: ['number', ''], TAB_RECAP_AUTOCOMPACT_COOLDOWN_MS: ['number', ''], TAB_RECAP_AUTOCOMPACT_SAFE_AT_MOST: ['number', ''],
    TAB_RECAP_AUTOCOMPACT_CLOSES_AT_LEAST: ['number', ''], TAB_RECAP_AUTOCOMPACT_COVERAGE_AT_LEAST: ['number', ''], TAB_RECAP_AUTOCOMPACT_RECHECK_IDLE_MS: ['number', ''],
    TAB_RECAP_AUTOCOMPACT_HOLD_IDLE: ['switch', 'on'], TAB_RECAP_AUTOCOMPACT_KINDS: ['text', [...KINDS_DEFAULT].join(',')], TAB_RECAP_AUTOCOMPACT_SHADOW_KINDS: ['text', ''],
    TAB_RECAP_AUTOCOMPACT_COVERAGE_BY: ['coverage', 'auto'], TAB_RECAP_AUTOCOMPACT_COVERAGE_MODEL: ['text', ''], TAB_RECAP_AUTOCOMPACT_COVERAGE_EFFORT: ['effort', ''],
    TAB_RECAP_JEV_URL: ['text', 'https://api.typesafe.ai/v1/systemone'], TAB_RECAP_JEV_MODEL: ['text', 'jev-1.13.0'],
    TAB_RECAP_CURATE_TIMEOUT_MS: ['number', ''], TAB_RECAP_CURATE_ANSWER: ['answer', 'text'], TAB_RECAP_CURATOR_REPAIR: ['once', 'off'],
    TAB_RECAP_REVIEW_BY: ['review', ''], TAB_RECAP_REVIEW_MODEL: ['text', ''], TAB_RECAP_REVIEW_EFFORT: ['effort', ''],
    TAB_RECAP_WIDTH: ['number', '0.3'], TAB_RECAP_MIN_COLS: ['number', '36'], TAB_RECAP_MAX_COLS: ['number', '64'], TAB_RECAP_MIN_TAB_COLS: ['number', '110'],
    TAB_RECAP_CLOSE_GRACE_MS: ['number', '30000'], TAB_RECAP_AGENTS: ['text', 'claude,codex,opencode'], TAB_RECAP_REMOTE_GUI_DIR: ['text', ''],
    TAB_RECAP_TABS: ['text', ''], TAB_RECAP_GLOW: ['glow', 'auto'],
    TAB_RECAP_ENGINE: ['engineMode', 'local'], TAB_RECAP_ENGINE_URL: ['text', ''],
    TAB_RECAP_ENDPOINT_URL: ['text', ''], TAB_RECAP_ENDPOINT_PROTOCOL: ['endpointProtocol', 'openai'], TAB_RECAP_ENDPOINT_KEY_ENV: ['text', ''],
    TAB_RECAP_MEMORY: ['switch', 'off'], TAB_RECAP_REDACT_PATTERNS: ['text', ''],
    TAB_RECAP_HINDSIGHT_URL: ['text', ''], TAB_RECAP_HINDSIGHT_KEY_ENV: ['text', ''],
} as const;

const PREFIX = 'TAB_RECAP_';

const idOfEnv = (env: Text): Text => textOf(env.slice(PREFIX.length).toLowerCase().split('_').map((word, at) => (at === 0 ? word : `${word.charAt(0).toUpperCase()}${word.slice(1)}`)).join(''));

type Shape = keyof typeof CHOICE_SETS | 'text' | 'number';

function extraOf(env: Text, shape: Shape, fallback: Text): ExtraSetting {
    const kind = shape === 'text' || shape === 'number' ? shape : 'choice';
    return { id: idOfEnv(env), env, kind, options: shape === 'text' || shape === 'number' ? [] : CHOICE_SETS[shape].map((word) => textOf(word)), fallback };
}

export const EXTRA_SETTINGS: readonly ExtraSetting[] = Object.entries(EXTRA_SPECS).map(([env, [shape, fallback]]) => extraOf(textOf(env), shape, textOf(fallback)));

export const READ_ONLY_EXTRAS: ReadonlySet<Text> = new Set([
    textOf('TAB_RECAP_CUSTOM_CMD'),
    textOf('TAB_RECAP_JEV_URL'),
    textOf('TAB_RECAP_REMOTE_GUI_DIR'),
    textOf('TAB_RECAP_ENGINE_URL'),
    textOf('TAB_RECAP_ENDPOINT_URL'),
    textOf('TAB_RECAP_ENDPOINT_KEY_ENV'),
    textOf('TAB_RECAP_HINDSIGHT_URL'),
    textOf('TAB_RECAP_HINDSIGHT_KEY_ENV'),
]);

const NUMBER_BOUNDS = {
    TAB_RECAP_WRITER_KEEP_NEWEST: ['whole', 1, 50], TAB_RECAP_WRITER_NEXT_HOURS: ['whole', 1, 720], TAB_RECAP_RECONCILE_EVERY: ['whole', 1, 10_000],
    TAB_RECAP_RUN_DEBOUNCE_MS: ['whole', 5_000, 300_000, 'zero'], TAB_RECAP_RUN_QUIET_MS: ['whole', 10_000, 600_000], TAB_RECAP_RUN_MAX_WAIT_MS: ['whole', 60_000, 3_600_000],
    TAB_RECAP_TIMEOUT_MS: ['whole', 1_000, 86_400_000], TAB_RECAP_CURATE_TIMEOUT_MS: ['whole', 1_000, 86_400_000],
    TAB_RECAP_KEEP_INPUT_DAYS: ['whole', 0, 999_999_999], TAB_RECAP_KEEP_BRIEF_DAYS: ['whole', 0, 60], TAB_RECAP_KEEP_DAYS: ['whole', 0, 999_999_999], TAB_RECAP_CLOSED_LANE_DAYS: ['whole', 0, 999_999_999],
    TAB_RECAP_AUTOCOMPACT_COVERAGE_BACKOFF_MS: ['whole', 60_000, 86_400_000, 'zero'], TAB_RECAP_AUTOCOMPACT_CEILING: ['whole', 10, 95],
    TAB_RECAP_AUTOCOMPACT_COOLDOWN_MS: ['whole', 0, 2_147_483_647], TAB_RECAP_AUTOCOMPACT_RECHECK_IDLE_MS: ['whole', 60_000, 86_400_000],
    TAB_RECAP_AUTOCOMPACT_SAFE_AT_MOST: ['decimal', 0.05, 0.5], TAB_RECAP_AUTOCOMPACT_CLOSES_AT_LEAST: ['decimal', 0.5, 0.95], TAB_RECAP_AUTOCOMPACT_COVERAGE_AT_LEAST: ['decimal', 0.3, 0.95],
    TAB_RECAP_WIDTH: ['decimal', 0.05, 0.6], TAB_RECAP_MIN_COLS: ['whole', 1, 500], TAB_RECAP_MAX_COLS: ['whole', 1, 500], TAB_RECAP_MIN_TAB_COLS: ['whole', 1, 1_000],
    TAB_RECAP_CLOSE_GRACE_MS: ['whole', 1_000, 3_600_000],
} as const;

const BOUNDS = new Map(Object.entries(NUMBER_BOUNDS).map(([env, bounds]) => [textOf(env), bounds]));

const REQUIRED_EXTRAS: ReadonlySet<Text> = new Set([textOf('TAB_RECAP_AGENTS')]);

const LINE_BREAK = /[\r\n]/;
const WHOLE_NUMBER = /^\d{1,15}$/;
const DECIMAL_NUMBER = /^\d+(\.\d+)?$/;
const QUOTED = /^(["']).*\1$/;

function numberFits(setting: ExtraSetting, value: Text): Fit {
    const bounds = BOUNDS.get(setting.env);
    if (value === '') {
        return FITS;
    }
    if (bounds === undefined || !(bounds[0] === 'whole' ? WHOLE_NUMBER : DECIMAL_NUMBER).test(value)) {
        return REFUSED;
    }
    const number = Number(value);
    const isZero = bounds[3] === 'zero' && number === 0;
    return isZero || (number >= bounds[1] && number <= bounds[2]) ? FITS : REFUSED;
}

export function extraFit(setting: ExtraSetting, value: Text): Fit {
    if (LINE_BREAK.test(value) || (REQUIRED_EXTRAS.has(setting.env) && value.split(',').every((item) => item.trim() === ''))) {
        return REFUSED;
    }
    if (setting.kind === 'number') {
        return numberFits(setting, value);
    }
    if (setting.kind === 'text') {
        return value.length >= 2 && QUOTED.test(value) ? REFUSED : FITS;
    }
    return setting.options.includes(value) ? FITS : REFUSED;
}
