import type { SettingGet, SettingReader } from '#src/daemon/settings.ts';
import { BACKEND_IDS, hasModel } from '@stateforge-labs/session-ledger';
import type { BackendId } from '@stateforge-labs/session-ledger';
import { countOf } from '@stateforge-labs/session-ledger';
import { environmentName, textOf, type EnvironmentName, type Text } from '@stateforge-labs/session-ledger';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { entriesOf } from '#src/recap/application/setup-changes.ts';
import { CHOICES, TEXTS } from '#src/recap/application/setup-fields.ts';
import { draftFrom, FIELDS } from '#src/recap/application/setup-state.ts';
import { choicesOf, EXTRA_SETTINGS, extraFit, READ_ONLY_EXTRAS, fitOf, modelHarnessOf, recapModelChoices } from '#src/recap/application/setting-options.ts';
import { FALLBACK_LISTS } from '#src/adapters/capability/model-lists.ts';
import type { Choices, Labels, ModelLists, OptionCatalog } from '#src/recap/application/setting-options.ts';
import { catalogFor } from '#src/i18n/index.ts';
import type { Draft, FieldId, Locks } from '#src/recap/application/setup-state.ts';

export type SettingKind = 'choice' | 'text' | 'number' | 'multi';

export interface SettingView {
    readonly id: Text;
    readonly env: EnvironmentName;
    readonly kind: SettingKind;
    readonly value: Text;
    readonly options: readonly Text[];
    readonly locked: Flag;
    readonly labels: Labels;
    readonly other: Flag;
}

export interface Rejected {
    readonly id: Text;
    readonly why: 'unknown' | 'locked' | 'invalid';
}

export interface Applied {
    readonly draft: Draft;
    readonly rejected: readonly Rejected[];
}

const NUMBER_FIELDS: ReadonlySet<FieldId> = new Set<FieldId>(['compactHint', 'autocompactAt']);
const ENGLISH: OptionCatalog = catalogFor('en');
const MODEL_PREFIX = 'model.';

const lockedBy = (lock: EnvironmentName | undefined): Flag => (lock === undefined ? NO : YES);

const RAW_KEYS = {
    locale: 'TAB_RECAP_LOCALE', recapLanguage: 'TAB_RECAP_RECAP_LANG', screenAgents: 'TAB_RECAP_SCREEN_AGENTS', gitNote: 'TAB_RECAP_GIT_NOTE',
    telemetryTags: 'TAB_RECAP_TELEMETRY_TAGS', effort: 'TAB_RECAP_EFFORT', compactTarget: 'TAB_RECAP_COMPACT_TARGET', compactHint: 'TAB_RECAP_COMPACT_HINT',
    contextWindow: 'TAB_RECAP_CONTEXT_WINDOW', compactBy: 'TAB_RECAP_COMPACT_BY', compactModel: 'TAB_RECAP_COMPACT_MODEL', compactEffort: 'TAB_RECAP_COMPACT_EFFORT',
    judgeBy: 'TAB_RECAP_JUDGE_BY', judgeModel: 'TAB_RECAP_JUDGE_MODEL', judgeEffort: 'TAB_RECAP_JUDGE_EFFORT', curateBy: 'TAB_RECAP_CURATE_BY',
    curateModel: 'TAB_RECAP_CURATE_MODEL', curateEffort: 'TAB_RECAP_CURATE_EFFORT', autocompact: 'TAB_RECAP_AUTOCOMPACT', autocompactAt: 'TAB_RECAP_AUTOCOMPACT_AT',
    autocompactStyle: 'TAB_RECAP_AUTOCOMPACT_STYLE', autocompactMissed: 'TAB_RECAP_AUTOCOMPACT_MISSED_FACTS', decideBy: 'TAB_RECAP_AUTOCOMPACT_BY',
    decideModel: 'TAB_RECAP_AUTOCOMPACT_MODEL', decideEffort: 'TAB_RECAP_AUTOCOMPACT_EFFORT', herdrEvents: 'TAB_RECAP_HERDR_EVENTS', compactNote: 'TAB_RECAP_COMPACT_NOTE',
} as const;

export type RawSettings = Parameters<typeof draftFrom>[1];

export const rawSettingsFrom = (get: SettingGet): RawSettings => {
    const raw = (field: keyof typeof RAW_KEYS): Text | undefined => {
        const value = get(RAW_KEYS[field]);
        return value === undefined ? undefined : textOf(value);
    };
    return {
        locale: raw('locale'), recapLanguage: raw('recapLanguage'), screenAgents: raw('screenAgents'), gitNote: raw('gitNote'), telemetryTags: raw('telemetryTags'),
        effort: raw('effort'), compactTarget: raw('compactTarget'), compactHint: raw('compactHint'), contextWindow: raw('contextWindow'),
        compactBy: raw('compactBy'), compactModel: raw('compactModel'), compactEffort: raw('compactEffort'), judgeBy: raw('judgeBy'), judgeModel: raw('judgeModel'),
        judgeEffort: raw('judgeEffort'), curateBy: raw('curateBy'), curateModel: raw('curateModel'), curateEffort: raw('curateEffort'), autocompact: raw('autocompact'),
        autocompactAt: raw('autocompactAt'), autocompactStyle: raw('autocompactStyle'), autocompactMissed: raw('autocompactMissed'), decideBy: raw('decideBy'),
        decideModel: raw('decideModel'), decideEffort: raw('decideEffort'), herdrEvents: raw('herdrEvents'), compactNote: raw('compactNote'),
    };
};

export const modelBackends: readonly BackendId[] = BACKEND_IDS.filter(hasModel);

export const settingIds: readonly Text[] = FIELDS.flatMap((field) => (field === 'model' ? modelBackends.map((id) => textOf(`${MODEL_PREFIX}${id}`)) : [textOf(field)]));

const entryOf = (draft: Draft, field: FieldId, key?: EnvironmentName): readonly [FieldId, EnvironmentName, Text] | undefined =>
    entriesOf(draft).find(([each, name]) => each === field && (key === undefined || name === key));

const modelKey = (id: BackendId): EnvironmentName => environmentName(textOf(`TAB_RECAP_MODEL_${id.toUpperCase()}`));

const backendOfModel = (id: Text): BackendId | undefined => modelBackends.find((backend) => `${MODEL_PREFIX}${backend}` === id);

function kindOf(field: FieldId, chosen: Flag): SettingKind {
    if (chosen === YES) {
        return 'choice';
    }
    return NUMBER_FIELDS.has(field) ? 'number' : 'text';
}

const otherOf = (choices: Choices | null): Flag => (choices !== null && choices.kind === 'choice' && choices.free !== null ? YES : NO);

const fixedChoices = (draft: Draft, field: FieldId): readonly Text[] | null => {
    const choice = CHOICES[field];
    return choice === undefined ? null : Array.from({ length: choice.size }, (_, at) => entryOf(choice.keep(draft, countOf(at)), field)?.[2] ?? textOf(''));
};

function choicesFor(draft: Draft, id: Text, lists: ModelLists, catalog: OptionCatalog): Choices | null {
    const backend = backendOfModel(id);
    if (backend !== undefined) {
        return recapModelChoices(modelHarnessOf(backend), lists, catalog);
    }
    const field = FIELDS.find((each) => each === id);
    return field === undefined ? null : choicesOf(draft, field, lists, catalog);
}

interface Located {
    readonly field: FieldId;
    readonly key: EnvironmentName | undefined;
}

function located(id: Text): Located | undefined {
    const backend = backendOfModel(id);
    if (backend !== undefined) {
        return { field: 'model', key: modelKey(backend) };
    }
    const field = FIELDS.find((each) => each === id);
    return field === undefined ? undefined : { field, key: undefined };
}

const kindFor = (field: FieldId, choices: Choices | null, fixed: readonly Text[] | null): SettingKind =>
    (choices === null || choices.kind === 'text' ? kindOf(field, fixed === null ? NO : YES) : choices.kind);

function viewOf(draft: Draft, locks: Locks, id: Text, lists: ModelLists, catalog: OptionCatalog): SettingView | undefined {
    const at = located(id);
    const entry = at === undefined ? undefined : entryOf(draft, at.field, at.key);
    if (at === undefined || entry === undefined) {
        return undefined;
    }
    const choices = choicesFor(draft, id, lists, catalog);
    const fixed = fixedChoices(draft, at.field);
    return { id, env: entry[1], kind: kindFor(at.field, choices, fixed), value: entry[2], options: choices?.options ?? fixed ?? [], locked: lockedBy(locks[at.field]), labels: choices?.labels ?? new Map(), other: otherOf(choices) };
}

export const settingsOf = (draft: Draft, locks: Locks, lists: ModelLists = FALLBACK_LISTS, catalog: OptionCatalog = ENGLISH): readonly SettingView[] =>
    settingIds.flatMap((id) => viewOf(draft, locks, id, lists, catalog) ?? []);

function withValue(draft: Draft, id: Text, value: Text): Draft | undefined {
    const backend = backendOfModel(id);
    if (backend !== undefined) {
        return { ...draft, models: { ...draft.models, [backend]: textOf(value.trim()) } };
    }
    const field = FIELDS.find((each) => each === id);
    const choice = field === undefined ? undefined : CHOICES[field];
    if (field === undefined) {
        return undefined;
    }
    if (choice !== undefined) {
        const at = Array.from({ length: choice.size }, (_, index) => entryOf(choice.keep(draft, countOf(index)), field)?.[2]).indexOf(value);
        return at < 0 ? undefined : choice.keep(draft, countOf(at));
    }
    return TEXTS[field]?.keep(draft, textOf(value));
}

type Verdict = Rejected['why'] | 'kept';

function verdictOf(draft: Draft, locks: Locks, id: Text, value: Text, lists: ModelLists): Verdict {
    const at = located(id);
    if (at === undefined) {
        return 'unknown';
    }
    if (locks[at.field] !== undefined) {
        return 'locked';
    }
    const current = entryOf(draft, at.field, at.key)?.[2] ?? textOf('');
    const choices = choicesFor(draft, id, lists, ENGLISH);
    return choices === null || fitOf(choices, value, current) === 'fits' ? 'kept' : 'invalid';
}

const isModel = (id: Text): Flag => (backendOfModel(id) !== undefined || id.endsWith('Model') ? YES : NO);

export function apply(draft: Draft, locks: Locks, assignments: ReadonlyMap<Text, Text>, lists: ModelLists = FALLBACK_LISTS): Applied {
    let next = draft;
    const rejected: Rejected[] = [];
    const ordered = [...[...assignments].filter(([id]) => isModel(id) === NO), ...[...assignments].filter(([id]) => isModel(id) === YES)];
    for (const [id, value] of ordered) {
        const verdict = verdictOf(next, locks, id, value, lists);
        const changed = verdict === 'kept' ? withValue(next, id, value) : undefined;
        if (verdict !== 'kept') {
            rejected.push({ id, why: verdict });
        } else if (changed === undefined) {
            rejected.push({ id, why: 'invalid' });
        } else {
            next = changed;
        }
    }
    return { draft: next, rejected };
}

export const settingsJson = (draft: Draft, locks: Locks, lists: ModelLists = FALLBACK_LISTS, catalog: OptionCatalog = ENGLISH): Text =>
    textOf(JSON.stringify(settingsOf(draft, locks, lists, catalog).map((view) => Object.assign(
        { id: view.id, env: view.env, kind: view.kind, value: view.value, options: view.options, locked: view.locked === YES },
        view.labels.size === 0 ? {} : { labels: Object.fromEntries(view.labels) },
        view.other === YES ? { other: true } : {},
    ))));

export const isExtra = (id: Text): Flag => (EXTRA_SETTINGS.some((extra) => extra.id === id) ? YES : NO);

export const extrasOf = (read: SettingReader, environment: SettingReader): readonly SettingView[] => EXTRA_SETTINGS.map((extra) => {
    const env = environmentName(extra.env);
    return { id: extra.id, env, kind: extra.kind, value: read(env) ?? extra.fallback, options: extra.options, locked: environment(env) === undefined && !READ_ONLY_EXTRAS.has(extra.env) ? NO : YES, labels: new Map(), other: NO };
});

export interface AppliedExtras {
    readonly values: ReadonlyMap<EnvironmentName, Text>;
    readonly rejected: readonly Rejected[];
}

export function applyExtras(assignments: ReadonlyMap<Text, Text>, read: SettingReader, environment: SettingReader): AppliedExtras {
    const values = new Map<EnvironmentName, Text>();
    const rejected: Rejected[] = [];
    for (const [id, raw] of assignments) {
        const extra = EXTRA_SETTINGS.find((each) => each.id === id);
        if (extra === undefined) {
            continue;
        }
        const env = environmentName(extra.env);
        const value = textOf(raw.trim());
        if (environment(env) !== undefined || READ_ONLY_EXTRAS.has(extra.env)) {
            rejected.push({ id, why: 'locked' });
        } else if (value !== (read(env) ?? extra.fallback)) {
            if (extraFit(extra, value) === 'refused') {
                rejected.push({ id, why: 'invalid' });
            } else {
                values.set(env, value);
            }
        }
    }
    return { values, rejected };
}
