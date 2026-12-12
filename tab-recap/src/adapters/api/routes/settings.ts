import { must, parseNonEmptyText, parseText, textOf, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import type { SettingView, SettingsSaveView, SettingsView } from '#src/ports/daemon-commands.ts';
import type { SettingJson, SettingsJson, SettingsSavedJson } from '#src/wire/api/index.ts';
import { YES } from '#src/recap/domain/gui-tab-parts.ts';
import { parseTabId } from '#src/recap/domain/ids.ts';
import { settingsReadHandler, settingsSaveHandler } from '../settings.ts';
import { answerOf } from '../errors.ts';
import { validated } from '../middleware/body.ts';
import { fail, json } from '../middleware/errors.ts';
import type { GroupRoutes, RouteHandler } from './types.ts';

const EMPTY_OBJECT: Text = textOf('{}');

const bodyOf = (body: Text): Text => (body === '' ? EMPTY_OBJECT : body);

const settingJson = (view: SettingView): SettingJson => ({
    id: view.id, env: view.env, kind: view.kind, value: view.value, options: view.options,
    ...(view.labels === null ? {} : { labels: Object.fromEntries(view.labels) }),
    ...(view.isOtherAllowed === YES ? { isOtherAllowed: true } : {}),
    isLocked: view.isLocked === YES, appliesOn: view.appliesOn,
});

const documentJson = (view: SettingsView): SettingsJson => ({ results: view.settings.map(settingJson), effectiveLocale: view.effectiveLocale });

const savedJson = (view: SettingsSaveView): SettingsSavedJson => ({ ...documentJson(view), saved: view.saved, rejected: view.rejected, isRewriting: view.isRewriting === YES, isRestartNeeded: view.isRestartNeeded === YES });

const get: RouteHandler = async (_request, context) => {
    if (context.commands === undefined) { return fail('unavailable'); }
    return answerOf(await context.commands.settings(), (view) => json(200, textOf(JSON.stringify(documentJson(view)))));
};

const update: RouteHandler = async (request, context) => {
    const body = validated('settings.update', bodyOf(request.body));
    if (body.kind === 'refused') { return body.answer; }
    const values = new Map<NonEmptyText, Text>();
    for (const [id, value] of Object.entries(body.value)) {
        const named = parseNonEmptyText(id);
        if (named.kind !== 'ok') { return fail('validation', null, new Map([[must(parseNonEmptyText('body')), [must(parseText('a setting id must not be empty'))]]])); }
        values.set(named.value, textOf(value));
    }
    if (context.commands === undefined) { return fail('unavailable'); }
    return answerOf(await context.commands.saveSettings(values), (view) => json(200, textOf(JSON.stringify(savedJson(view)))));
};

const openEditor: RouteHandler = async (request, context) => {
    const body = validated('settings.openEditor', bodyOf(request.body));
    if (body.kind === 'refused') { return body.answer; }
    const tab = body.value.tab === undefined ? null : parseTabId(body.value.tab);
    if (tab?.kind === 'err') { return fail('unknown-tab'); }
    if (context.commands === undefined) { return fail('unavailable'); }
    return answerOf(await context.commands.openSettingsEditor(tab === null ? null : tab.value), (view) => json(202, textOf(JSON.stringify({ tab: view.tab, isOpened: true }))));
};

export const settingsRoutes: GroupRoutes = {
    group: 'settings',
    handlers: { 'settings.get': get, 'settings.update': update, 'settings.openEditor': openEditor },
    legacy: [{ pattern: /^\/v1\/settings$/u, handlers: { GET: settingsReadHandler, PUT: settingsSaveHandler } }],
};
