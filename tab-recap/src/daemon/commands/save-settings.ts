import { blankRecap, environmentName, failureCauseOf, hasRecap, must, parseNonEmptyText, parseThrown, textOf, unknown, type EnvironmentName, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import type { DaemonApiPort, SettingView, SettingsSaveView } from '#src/ports/daemon-commands.ts';
import { appliesOnOf } from '#src/wire/api/index.ts';
import { changes, initial } from '#src/recap/application/setup-keys.ts';
import { scopedStore } from '#src/adapters/db/scoped-reads.ts';
import { knownOr } from '#src/ports/guarded-reads.ts';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { parseTabId, type ScopeId } from '#src/recap/domain/ids.ts';
import { environmentReader, settingReader } from '../config.ts';
import { changesLanguage, crossRefused, writeConfig } from '../desktop-settings.ts';
import { apply, applyExtras, isExtra, type AppliedExtras, type Rejected } from '../desktop-settings-model.ts';
import { EXTRA_SETTINGS } from '#src/recap/application/setting-options.ts';
import type { SettingReader } from '../settings.ts';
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

function sound(extras: AppliedExtras, after: SettingReader): AppliedExtras {
    const refused = crossRefused(extras.values, after);
    const crossed = refused.flatMap((env): Rejected[] => {
        const found = EXTRA_SETTINGS.find((extra) => environmentName(extra.env) === env);
        return found === undefined ? [] : [{ id: found.id, why: 'invalid' }];
    });
    return { values: new Map([...extras.values].filter(([env]) => !refused.includes(env))), rejected: [...extras.rejected, ...crossed] };
}

function idsOf(written: ReadonlyMap<EnvironmentName, Text>, listed: readonly SettingView[]): readonly NonEmptyText[] {
    const idOfEnv = new Map(listed.map((setting): [Text, NonEmptyText] => [textOf(setting.env), setting.id]));
    return [...written.keys()].flatMap((env): NonEmptyText[] => {
        const id = idOfEnv.get(textOf(env));
        if (id !== undefined) { return [id]; }
        const fallback = parseNonEmptyText(env);
        return fallback.kind === 'ok' ? [fallback.value] : [];
    });
}

function reportOf(written: ReadonlyMap<EnvironmentName, Text>, rejected: readonly Rejected[]): SettingsSaveView {
    const view = viewsOf(load());
    const restart = [...written.keys()].some((env) => appliesOnOf(env) === 'restart');
    return { ...view, saved: idsOf(written, view.settings), rejected, isRewriting: changesLanguage(written), isRestartNeeded: restart ? YES : NO };
}

export const makeSaveSettings: CommandMaker<'saveSettings'> = (deps) => (values): Saved => {
    try {
        const assignments = new Map([...values].map(([id, value]) => [textOf(id), value]));
        const before = load();
        const applied = apply(before.draft, before.locks, partOf(assignments, NO), before.lists);
        const modal = changes({ ...initial(before.draft, before.locks), draft: applied.draft });
        const proposed = applyExtras(partOf(assignments, YES), settingReader(), environmentReader);
        const extras = sound(proposed, (env) => proposed.values.get(env) ?? modal.get(env) ?? settingReader()(env));
        const written = new Map([...modal, ...extras.values]);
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
