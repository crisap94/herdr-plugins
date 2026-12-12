import { countOf, MINIMUM_DEFAULT, parseAutocompactStyle, STYLE_NUMBERS, textOf, type Count, type Text } from '@stateforge-labs/session-ledger';
import { environmentName, type EnvironmentName } from '@stateforge-labs/session-ledger';
import type { DesktopSettings, SettingsSave } from '#src/adapters/api/call.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { join } from 'node:path';
import { setValues } from '#src/adapters/os/config/file.ts';
import { notReadyLine, openCliStore } from './cli-store.ts';
import type { SettingReader } from './settings.ts';
import { configDirectory, environmentReader, localeFrom, loadSettings, messagesOf, settingGetter, parseSettingsFile, stateDirectory } from './config.ts';
import { catalogFor } from '#src/i18n/index.ts';
import type { ModelLists } from '#src/ports/model-lists.ts';
import { modelListsNow } from './model-lists.ts';
import { apply, rawSettingsFrom, settingsJson, type Rejected } from './desktop-settings-model.ts';
import { requestRewrites } from '#src/recap/application/setup-changes.ts';
import { changes, draftFrom, initial, locksOf } from '#src/recap/application/setup-keys.ts';
import type { Draft, Locks } from '#src/recap/application/setup-keys.ts';

const LANGUAGE_KEYS = [environmentName(textOf('TAB_RECAP_RECAP_LANG')), environmentName(textOf('TAB_RECAP_LOCALE'))];

export interface SettingsSaved {
    readonly report: Text;
    readonly rejected: Count;
}

interface Loaded {
    readonly draft: Draft;
    readonly locks: Locks;
    readonly lists: ModelLists;
}

interface Outcome {
    readonly saved: readonly EnvironmentName[];
    readonly rejected: readonly Rejected[];
    readonly rewrites: Text | null;
}

function load(): Loaded {
    const config = loadSettings();
    return { draft: draftFrom(config, rawSettingsFrom(settingGetter())), locks: locksOf(environmentReader), lists: modelListsNow(fsPathOf(stateDirectory())) };
}

function reportOf(loaded: Loaded, outcome: Outcome | null): Text {
    const effective = localeFrom(textOf(loaded.draft.locale), environmentReader);
    const settings: unknown = JSON.parse(settingsJson(loaded.draft, loaded.locks, loaded.lists, catalogFor(effective)));
    const outcomeFields = outcome === null ? {} : { saved: outcome.saved, rejected: outcome.rejected, ...(outcome.rewrites === null ? {} : { rewrites: outcome.rewrites }) };
    return textOf(JSON.stringify({ locale: { setting: loaded.draft.locale, effective }, settings, ...outcomeFields }));
}

export const writeConfig = (values: ReadonlyMap<EnvironmentName, Text>): void => {
    setValues(fsPathOf(join(configDirectory(), 'config.env')), values, parseSettingsFile);
};

export const changesLanguage = (values: ReadonlyMap<EnvironmentName, Text>): Flag => (LANGUAGE_KEYS.some((key) => values.has(key)) ? YES : NO);

function persist(values: ReadonlyMap<EnvironmentName, Text>): Text | null {
    writeConfig(values);
    if (changesLanguage(values) === NO) {
        return null;
    }
    const store = openCliStore();
    if (store.kind !== 'ready') {
        return notReadyLine(store, messagesOf());
    }
    requestRewrites(null, store);
    return null;
}

export const readSettings = (): Text => reportOf(load(), null);

export function saveSettings(assignments: ReadonlyMap<Text, Text>): SettingsSaved {
    const loaded = load();
    const applied = apply(loaded.draft, loaded.locks, assignments, loaded.lists);
    const values = changes({ ...initial(loaded.draft, loaded.locks), draft: applied.draft });
    const rewrites = values.size > 0 ? persist(values) : null;
    return { report: reportOf(load(), { saved: [...values.keys()], rejected: applied.rejected, rewrites }), rejected: countOf(applied.rejected.length) };
}

export const desktopSettings: DesktopSettings = {
    read: readSettings,
    save: (assignments): SettingsSave => {
        const saved = saveSettings(assignments);
        return { body: saved.report, rejected: saved.rejected };
    },
};

const numberOr = (raw: Text | undefined, fallback: Count): Count => {
    const parsed = Number((raw ?? '').trim().replace(/%$/, ''));
    return (raw ?? '').trim() === '' || !Number.isFinite(parsed) ? fallback : countOf(parsed);
};

const STYLE_KEY = environmentName(textOf('TAB_RECAP_AUTOCOMPACT_STYLE'));
const MINIMUM_KEY = environmentName(textOf('TAB_RECAP_AUTOCOMPACT_AT'));
const MIN_COLS_KEY = environmentName(textOf('TAB_RECAP_MIN_COLS'));
const MAX_COLS_KEY = environmentName(textOf('TAB_RECAP_MAX_COLS'));

type Rule = (value: Count) => Flag;

const above = (limit: Count): Rule => (value) => (value > limit ? NO : YES);

const atMost = (limit: Count): Rule => (value) => (value <= limit ? NO : YES);

const atLeast = (limit: Count): Rule => (value) => (value >= limit ? NO : YES);

const below = (limit: Count): Rule => (value) => (value < limit ? NO : YES);

export function crossRefused(values: ReadonlyMap<EnvironmentName, Text>, after: SettingReader): readonly EnvironmentName[] {
    const band = STYLE_NUMBERS[parseAutocompactStyle(after(STYLE_KEY))].verdict;
    const minCols = numberOr(after(MIN_COLS_KEY), countOf(36));
    const maxCols = numberOr(after(MAX_COLS_KEY), countOf(64));
    const rules = new Map<Text, Rule>([
        [textOf('TAB_RECAP_AUTOCOMPACT_CEILING'), above(numberOr(after(MINIMUM_KEY), countOf(MINIMUM_DEFAULT)))],
        [textOf('TAB_RECAP_AUTOCOMPACT_SAFE_AT_MOST'), below(countOf(band.undecidedFrom))],
        [textOf('TAB_RECAP_AUTOCOMPACT_CLOSES_AT_LEAST'), above(countOf(band.undecidedTo))],
        [textOf('TAB_RECAP_MIN_COLS'), atMost(maxCols)],
        [textOf('TAB_RECAP_MAX_COLS'), atLeast(minCols)],
    ]);
    return [...values].filter(([env, value]) => value !== '' && rules.get(textOf(env))?.(numberOr(value, countOf(0))) === YES).map(([env]) => env);
}
