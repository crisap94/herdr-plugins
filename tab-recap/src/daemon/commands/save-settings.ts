import { failureCauseOf, parseNonEmptyText, parseThrown, textOf, unknown, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import type { DaemonApiPort, SettingView, SettingsSaveView } from '#src/ports/daemon-commands.ts';
import { catalogFor } from '#src/i18n/index.ts';
import { changes, draftFrom, initial, locksOf, type Draft, type Locks } from '#src/recap/application/setup-keys.ts';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { environmentReader, localeFrom, loadSettings, settingGetter, stateDirectory } from '../config.ts';
import { saveSettings } from '../desktop-settings.ts';
import { apply, rawSettingsFrom, settingsOf, type SettingView as ModelView } from '../desktop-settings-model.ts';
import { modelListsNow } from '../model-lists.ts';
import type { ModelLists } from '#src/recap/application/setting-options.ts';
import type { CommandMaker } from './deps.ts';

type Saved = ReturnType<DaemonApiPort['saveSettings']>;

interface Loaded {
    readonly draft: Draft;
    readonly locks: Locks;
    readonly lists: ModelLists;
}

const LANGUAGE_ENVIRONMENT: ReadonlySet<Text> = new Set([textOf('TAB_RECAP_RECAP_LANG'), textOf('TAB_RECAP_LOCALE')]);

const load = (): Loaded => ({ draft: draftFrom(loadSettings(), rawSettingsFrom(settingGetter())), locks: locksOf(environmentReader), lists: modelListsNow(fsPathOf(stateDirectory())) });

function viewOf(model: ModelView): SettingView | null {
    const id = parseNonEmptyText(model.id);
    const env = parseNonEmptyText(model.env);
    if (id.kind !== 'ok' || env.kind !== 'ok') { return null; }
    return { id: id.value, env: env.value, kind: model.kind, value: model.value, options: model.options, labels: model.labels.size === 0 ? null : model.labels, isOtherAllowed: model.other, isLocked: model.locked, appliesOn: 'now' };
}

function reportOf(after: Loaded, saved: readonly NonEmptyText[], rejected: SettingsSaveView['rejected']): SettingsSaveView {
    const effectiveLocale = localeFrom(textOf(after.draft.locale), environmentReader);
    const settings = settingsOf(after.draft, after.locks, after.lists, catalogFor(effectiveLocale)).flatMap((model) => { const view = viewOf(model); return view === null ? [] : [view]; });
    const rewriting = saved.some((name) => LANGUAGE_ENVIRONMENT.has(textOf(name)));
    return { settings, effectiveLocale: textOf(effectiveLocale), saved, rejected, isRewriting: rewriting ? YES : NO, isRestartNeeded: NO };
}

export const makeSaveSettings: CommandMaker<'saveSettings'> = () => (values): Saved => {
    try {
        const assignments = new Map([...values].map(([id, value]) => [textOf(id), value]));
        const before = load();
        const applied = apply(before.draft, before.locks, assignments, before.lists);
        const written = changes({ ...initial(before.draft, before.locks), draft: applied.draft });
        saveSettings(assignments);
        const saved = [...written.keys()].flatMap((name) => { const parsed = parseNonEmptyText(name); return parsed.kind === 'ok' ? [parsed.value] : []; });
        return Promise.resolve({ kind: 'ok', value: reportOf(load(), saved, applied.rejected) });
    } catch (error) {
        return Promise.resolve(unknown({ why: 'unreadable', detail: failureCauseOf(parseThrown(error)) }));
    }
};
