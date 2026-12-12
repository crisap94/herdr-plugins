import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { must, parseText, textOf, type Directory, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import type { TabRowJson } from '#src/wire/api/index.ts';
import { YES } from '#src/recap/domain/gui-tab-parts.ts';
import { saying } from '#src/recap/domain/saying.ts';
import { guiFileName } from '#src/recap/domain/gui-tab.ts';
import { isFields } from '#src/recap/domain/fields.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { API_FILE, API_NO_INDEX } from '../constants.ts';
import { INDEX_FILE } from '../../desktop/constants.ts';
import type { Handler } from '../call.ts';
import { sendFailure, sendJson } from '../reply.ts';
import { tabOf, withTab } from '../tab.ts';
import { answerOf } from '../errors.ts';
import { fail, json } from '../middleware/errors.ts';
import { publishedTab, tabParam } from '../middleware/path.ts';
import type { GroupRoutes, RouteAnswer, RouteHandler } from './types.ts';

function fileText(dir: Directory, name: NonEmptyText): Text | null {
    try {
        return must(parseText(readFileSync(join(dir, name), 'utf8')));
    } catch {
        return null;
    }
}

function tabFile(tab: ScopeId | null): NonEmptyText | null {
    const name = tab === null ? null : guiFileName(tab);
    return name === null || name === INDEX_FILE || name === API_FILE ? null : name;
}

function rowsOf(index: Text): readonly TabRowJson[] {
    const rows: TabRowJson[] = [];
    try {
        const parsed: unknown = JSON.parse(index);
        const tabs: unknown = isFields(parsed) ? parsed['tabs'] : null;
        const listed: readonly unknown[] = Array.isArray(tabs) ? tabs : [];
        for (const row of listed) {
            if (!isFields(row)) { continue; }
            const tab = row['tab'];
            if (typeof tab !== 'string' || tab === '') { continue; }
            rows.push({ ...row, id: tab, url: `/api/v1/tabs/${encodeURIComponent(tab)}/`, host: 'desktop', isColumnHidden: row['isColumnHidden'] === true, updatedAt: typeof row['at'] === 'number' ? row['at'] : 0 });
        }
    } catch {
        return rows;
    }
    return rows;
}

const index: Handler = (call, context) => {
    sendJson(call.response, 200, fileText(context.dir, INDEX_FILE) ?? API_NO_INDEX);
};

const document: Handler = (call, context, params) => {
    const name = tabFile(tabOf(params[0]));
    const text = name === null ? null : fileText(context.dir, name);
    if (text === null) {
        sendFailure(call.response, 404, 'unknown-tab');
        return;
    }
    sendJson(call.response, 200, text);
};

const QUEUED = must(parseText('{"queued":true}'));

const refresh = withTab(async (tab, call, context) => {
    if (context.commands === undefined) {
        context.requests.request(tab);
        sendJson(call.response, 202, QUEUED);
        return;
    }
    const answered = await context.commands.refresh(tab);
    if (answered.kind === 'ok') { return sendJson(call.response, 202, QUEUED); }
    if (answered.kind === 'refused') { return sendFailure(call.response, 404, answered.reason); }
    sendFailure(call.response, 500, 'internal', must(parseText(saying(answered.why))));
});

const list: RouteHandler = (_request, context) => Promise.resolve(json(200, textOf(JSON.stringify({ results: rowsOf(fileText(context.dir, INDEX_FILE) ?? API_NO_INDEX) }))));

const get: RouteHandler = (request, context) => {
    const tab = tabParam(request);
    const name = tabFile(tab);
    const text = name === null || tab === null ? null : fileText(context.dir, name);
    return Promise.resolve(text === null ? fail('unknown-tab') : { kind: 'json', status: 200, body: text });
};

const queued = (tab: ScopeId): RouteAnswer => json(202, textOf(JSON.stringify({ tab, isQueued: true })));

const queue: RouteHandler = async (request, context) => {
    if (context.commands !== undefined) {
        const tab = tabParam(request);
        return tab === null ? fail('unknown-tab') : answerOf(await context.commands.refresh(tab), () => queued(tab));
    }
    const found = publishedTab(request, context.dir);
    if (found.kind === 'refused') { return found.answer; }
    context.requests.request(found.tab);
    return queued(found.tab);
};

const openView: RouteHandler = async (request, context) => {
    const tab = tabParam(request);
    if (tab === null) { return fail('unknown-tab'); }
    if (context.commands === undefined) { return fail('unavailable'); }
    return answerOf(await context.commands.openView(tab), (view) => json(202, textOf(JSON.stringify({ tab: view.tab, isOpened: view.isOpened === YES }))));
};

export const tabsRoutes: GroupRoutes = {
    group: 'tabs',
    handlers: { 'tabs.list': list, 'tabs.get': get, 'tabs.refresh': queue, 'tabs.openView': openView },
    legacy: [
        { pattern: /^\/v1\/index$/u, handlers: { GET: index } },
        { pattern: /^\/v1\/tabs\/([^/]+)$/u, handlers: { GET: document } },
        { pattern: /^\/v1\/tabs\/([^/]+)\/refresh$/u, handlers: { POST: refresh } },
    ],
};
