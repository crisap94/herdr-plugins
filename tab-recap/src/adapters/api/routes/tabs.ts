import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { must, parseText, type Directory, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { saying } from '#src/recap/domain/saying.ts';
import { guiFileName } from '#src/recap/domain/gui-tab.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { API_FILE, API_NO_INDEX } from '../constants.ts';
import { INDEX_FILE } from '../../desktop/constants.ts';
import type { Handler } from '../call.ts';
import { sendFailure, sendJson } from '../reply.ts';
import { tabOf, withTab } from '../tab.ts';
import type { GroupRoutes } from './types.ts';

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

export const tabsRoutes: GroupRoutes = {
    group: 'tabs',
    handlers: {},
    legacy: [
        { pattern: /^\/v1\/index$/u, handlers: { GET: index } },
        { pattern: /^\/v1\/tabs\/([^/]+)$/u, handlers: { GET: document } },
        { pattern: /^\/v1\/tabs\/([^/]+)\/refresh$/u, handlers: { POST: refresh } },
    ],
};
