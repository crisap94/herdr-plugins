import type { SettingGet } from '#src/daemon/settings.ts';
import { BACKEND_IDS, hasModel } from '@stateforge-labs/session-ledger';
import type { BackendId } from '@stateforge-labs/session-ledger';
import { countOf } from '@stateforge-labs/session-ledger';
import { environmentName, textOf, type EnvironmentName, type Text } from '@stateforge-labs/session-ledger';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { entriesOf } from '#src/recap/application/setup-changes.ts';
import { CHOICES, TEXTS } from '#src/recap/application/setup-fields.ts';
import { draftFrom, FIELDS } from '#src/recap/application/setup-state.ts';
import type { Draft, FieldId, Locks } from '#src/recap/application/setup-state.ts';

export type SettingKind = 'choice' | 'text' | 'number';

export interface SettingView {
    readonly id: Text;
    readonly env: EnvironmentName;
    readonly kind: SettingKind;
    readonly value: Text;
    readonly options: readonly Text[];
    readonly locked: Flag;
}

export interface Rejected {
    readonly id: Text;
    readonly why: 'unknown' | 'locked';
}

export interface Applied {
    readonly draft: Draft;
    readonly rejected: readonly Rejected[];
}

const NUMBER_FIELDS: ReadonlySet<FieldId> = new Set<FieldId>(['compactTarget', 'compactHint', 'contextWindow', 'autocompactAt']);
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

function viewOf(draft: Draft, locks: Locks, id: Text): SettingView | undefined {
    const backend = backendOfModel(id);
    if (backend !== undefined) {
        const entry = entryOf(draft, 'model', modelKey(backend));
        return entry === undefined ? undefined : { id, env: entry[1], kind: 'text', value: entry[2], options: [], locked: lockedBy(locks.model) };
    }
    const field = FIELDS.find((each) => each === id);
    const entry = field === undefined ? undefined : entryOf(draft, field);
    if (field === undefined || entry === undefined) {
        return undefined;
    }
    const choice = CHOICES[field];
    const options = choice === undefined ? [] : Array.from({ length: choice.size }, (_, at) => entryOf(choice.keep(draft, countOf(at)), field)?.[2] ?? textOf(''));
    const kind = kindOf(field, choice === undefined ? NO : YES);
    return { id, env: entry[1], kind, value: entry[2], options, locked: lockedBy(locks[field]) };
}

export const settingsOf = (draft: Draft, locks: Locks): readonly SettingView[] => settingIds.flatMap((id) => viewOf(draft, locks, id) ?? []);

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

export function apply(draft: Draft, locks: Locks, assignments: ReadonlyMap<Text, Text>): Applied {
    let next = draft;
    const rejected: Rejected[] = [];
    for (const [id, value] of assignments) {
        const field = backendOfModel(id) === undefined ? FIELDS.find((each) => each === id) : 'model';
        const changed = field === undefined || locks[field] !== undefined ? undefined : withValue(next, id, value);
        if (changed === undefined) {
            rejected.push({ id, why: field !== undefined && locks[field] !== undefined ? 'locked' : 'unknown' });
        } else {
            next = changed;
        }
    }
    return { draft: next, rejected };
}

export const settingsJson = (draft: Draft, locks: Locks): Text =>
    textOf(JSON.stringify(settingsOf(draft, locks).map((view) => ({ id: view.id, env: view.env, kind: view.kind, value: view.value, options: view.options, locked: view.locked === YES }))));
