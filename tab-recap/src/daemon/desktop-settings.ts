import { countOf, textOf, type Count, type Text } from '@stateforge-labs/session-ledger';
import { environmentName, type EnvironmentName } from '@stateforge-labs/session-ledger';
import type { DesktopSettings, SettingsSave } from '#src/adapters/api/call.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { join } from 'node:path';
import { setValues } from '#src/adapters/os/config/file.ts';
import { notReadyLine, openCliStore } from './cli-store.ts';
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
