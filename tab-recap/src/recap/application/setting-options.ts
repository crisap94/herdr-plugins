import { BACKEND_IDS, COMPACTABLE, countOf, hasModel, HINT_MAX, HINT_MIN, MINIMUM_MAX, MINIMUM_MIN, textOf, windowOf } from '@stateforge-labs/session-ledger';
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
    readonly kind: Extract<ChoiceKind, 'choice' | 'text'>;
    readonly options: readonly Text[];
    readonly fallback: Text;
}

const extra = (id: Text, env: Text, kind: ExtraSetting['kind'], options: readonly Text[], fallback: Text = EMPTY): ExtraSetting => ({ id, env, kind, options, fallback });

export const EXTRA_SETTINGS: readonly ExtraSetting[] = [
    extra(textOf('agentTools'), textOf('TAB_RECAP_AGENT_TOOLS'), 'choice', ['on', 'off'].map((word) => textOf(word)), textOf('off')),
    extra(textOf('hooksFeed'), textOf('TAB_RECAP_HOOKS_FEED'), 'choice', ['', 'on', 'off'].map((word) => textOf(word))),
    extra(textOf('reviewBy'), textOf('TAB_RECAP_REVIEW_BY'), 'choice', ['', 'recap', 'auto', ...BACKEND_IDS, 'off'].map((word) => textOf(word))),
    extra(textOf('reviewModel'), textOf('TAB_RECAP_REVIEW_MODEL'), 'text', []),
    extra(textOf('reviewEffort'), textOf('TAB_RECAP_REVIEW_EFFORT'), 'choice', ['', 'low', 'medium', 'high', 'default'].map((word) => textOf(word))),
    extra(textOf('remoteGuiDir'), textOf('TAB_RECAP_REMOTE_GUI_DIR'), 'text', []),
];

const LINE_BREAK = /[\r\n]/;

export const extraFit = (setting: ExtraSetting, value: Text): Fit => {
    if (LINE_BREAK.test(value)) {
        return REFUSED;
    }
    return setting.kind === 'text' || setting.options.includes(value) ? FITS : REFUSED;
};
