import { blankRecap, environmentName, failureCauseOf, hasRecap, must, parseThrown, textOf, unknown, type EnvironmentName, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import type { DaemonApiPort, SettingsSaveView } from '#src/ports/daemon-commands.ts';
import { appliesOnOf } from '#src/wire/api/index.ts';
import { changes, initial } from '#src/recap/application/setup-keys.ts';
import { scopedStore } from '#src/adapters/db/scoped-reads.ts';
import { knownOr } from '#src/ports/guarded-reads.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { parseTabId, type ScopeId } from '#src/recap/domain/ids.ts';
import { environmentReader, settingReader } from '../config.ts';
import { changesLanguage, writeConfig } from '../desktop-settings.ts';
import { apply, applyExtras, isExtra, type Rejected } from '../desktop-settings-model.ts';
import type { Wired } from '../wired.ts';
import type { CommandMaker } from './deps.ts';
import { load, viewsOf } from './read-settings.ts';
import { makeRefresh } from './refresh.ts';

type Saved = ReturnType<DaemonApiPort['saveSettings']>;

const partOf = (assignments: ReadonlyMap<Text, Text>, wanted: Flag): ReadonlyMap<Text, Text> => new Map([...assignments].filter(([id]) => isExtra(id) === wanted));

function rewriteTabs(wired: Wired): readonly ScopeId[] {
    const scoped = scopedStore(wired.store);
    const live = scoped.views.liveLanes();
    const seen = live.kind === 'read' ? live.lanes.map((lane) => lane.tab) : [];
    return [...new Set(seen)].filter((tab) => hasRecap(knownOr(scoped.records.readRecap(must(parseTabId(String(tab)))), null) ?? blankRecap(must(parseTabId(String(tab))))));
}

function reportOf(written: ReadonlyMap<EnvironmentName, Text>, rejected: readonly Rejected[]): SettingsSaveView {
    const view = viewsOf(load());
    const saved = view.settings.filter((setting) => written.has(environmentName(textOf(setting.env)))).map((setting): NonEmptyText => setting.id);
    const restart = view.settings.some((setting) => saved.includes(setting.id) && appliesOnOf(setting.env) === 'restart');
    return { ...view, saved, rejected, isRewriting: changesLanguage(written), isRestartNeeded: restart ? YES : NO };
}

export const makeSaveSettings: CommandMaker<'saveSettings'> = (deps) => (values): Saved => {
    try {
        const assignments = new Map([...values].map(([id, value]) => [textOf(id), value]));
        const before = load();
        const applied = apply(before.draft, before.locks, partOf(assignments, NO), before.lists);
        const extras = applyExtras(partOf(assignments, YES), settingReader(), environmentReader);
        const written = new Map([...changes({ ...initial(before.draft, before.locks), draft: applied.draft }), ...extras.values]);
        if (written.size > 0) { writeConfig(written); }
        if (changesLanguage(written) === YES) {
            const refresh = makeRefresh(deps);
            rewriteTabs(deps.wired()).forEach((tab) => { void refresh(tab); });
        }
        return Promise.resolve({ kind: 'ok', value: reportOf(written, [...applied.rejected, ...extras.rejected]) });
    } catch (error) {
        return Promise.resolve(unknown({ why: 'unreadable', detail: failureCauseOf(parseThrown(error)) }));
    }
};
