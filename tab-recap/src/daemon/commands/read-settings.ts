import { failureCauseOf, parseNonEmptyText, parseThrown, textOf, unknown } from '@stateforge-labs/session-ledger';
import type { DaemonApiPort, SettingView, SettingsView } from '#src/ports/daemon-commands.ts';
import { appliesOnOf } from '#src/wire/api/index.ts';
import { catalogFor } from '#src/i18n/index.ts';
import { draftFrom, locksOf, type Draft, type Locks } from '#src/recap/application/setup-keys.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import type { ModelLists } from '#src/recap/application/setting-options.ts';
import { environmentReader, loadSettings, localeFrom, settingGetter, settingReader, stateDirectory } from '../config.ts';
import { extrasOf, rawSettingsFrom, settingsOf, type SettingView as ModelView } from '../desktop-settings-model.ts';
import { modelListsNow } from '../model-lists.ts';
import type { CommandMaker } from './deps.ts';

export interface Loaded {
    readonly draft: Draft;
    readonly locks: Locks;
    readonly lists: ModelLists;
}

export const load = (): Loaded => ({ draft: draftFrom(loadSettings(), rawSettingsFrom(settingGetter())), locks: locksOf(environmentReader), lists: modelListsNow(fsPathOf(stateDirectory())) });

function viewOf(model: ModelView): SettingView | null {
    const id = parseNonEmptyText(model.id);
    const env = parseNonEmptyText(model.env);
    if (id.kind !== 'ok' || env.kind !== 'ok') { return null; }
    return { id: id.value, env: env.value, kind: model.kind, value: model.value, options: model.options, labels: model.labels.size === 0 ? null : model.labels, isOtherAllowed: model.other, isLocked: model.locked, appliesOn: appliesOnOf(env.value) };
}

export function viewsOf(loaded: Loaded): SettingsView {
    const effectiveLocale = localeFrom(textOf(loaded.draft.locale), environmentReader);
    const models = [...settingsOf(loaded.draft, loaded.locks, loaded.lists, catalogFor(effectiveLocale)), ...extrasOf(settingReader(), environmentReader)];
    return { settings: models.flatMap((model) => { const view = viewOf(model); return view === null ? [] : [view]; }), effectiveLocale: textOf(effectiveLocale) };
}

export const makeSettings: CommandMaker<'settings'> = () => (): ReturnType<DaemonApiPort['settings']> => {
    try {
        return Promise.resolve({ kind: 'ok', value: viewsOf(load()) });
    } catch (error) {
        return Promise.resolve(unknown({ why: 'unreadable', detail: failureCauseOf(parseThrown(error)) }));
    }
};
