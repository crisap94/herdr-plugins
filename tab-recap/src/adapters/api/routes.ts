import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Directory } from '@stateforge-labs/session-ledger';
import { must } from '@stateforge-labs/session-ledger';
import { guiFileName } from '#src/recap/domain/gui-tab.ts';
import { NO } from '#src/recap/domain/gui-tab-parts.ts';
import type { Pid } from '#src/recap/domain/pid.ts';
import { SYSTEM_PID } from './discovery.ts';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { parseText, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { API_FILE, API_NO_INDEX, API_VERSION } from './constants.ts';
import { INDEX_FILE } from '../desktop/constants.ts';
import type { ApiContext, ApiCall, Handler } from './call.ts';
import { sendEmpty, sendFailure, sendJson } from './reply.ts';
import { eventsHandler } from './events.ts';
import { answerHandler, compactHandler, compactStartHandler, handoffHandler, replyHandler } from './actions.ts';
import { settingsReadHandler, settingsSaveHandler } from './settings.ts';
import { tabOf, withTab } from './tab.ts';

type Verb = 'GET' | 'POST' | 'PUT' | 'DELETE';

const isVerb = (method: unknown): method is Verb => method === 'GET' || method === 'POST' || method === 'PUT' || method === 'DELETE';

interface Route {
    readonly pattern: RegExp;
    readonly handlers: Readonly<Partial<Record<Verb, Handler>>>;
}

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

const healthOf = (self: Pid): Handler => (call, context) => {
    sendJson(call.response, 200, must(parseText(JSON.stringify({ ok: true, version: API_VERSION, pid: self, startedAt: call.startedAt, seq: context.bus.current() }))));
};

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

const refresh = withTab((tab, call, context) => {
    context.requests.request(tab);
    sendJson(call.response, 202, must(parseText('{"queued":true}')));
});

const lend = withTab((tab, call, context) => {
    if (context.leases.renew(tab) === NO) {
        sendFailure(call.response, 429, 'too-many-leases');
        return;
    }
    sendEmpty(call.response, 204);
});

const release = withTab((tab, call, context) => {
    context.leases.drop(tab);
    sendEmpty(call.response, 204);
});

const routesFor = (self: Pid): readonly Route[] => [
    { pattern: /^\/v1\/health$/u, handlers: { GET: healthOf(self) } },
    { pattern: /^\/v1\/index$/u, handlers: { GET: index } },
    { pattern: /^\/v1\/settings$/u, handlers: { GET: settingsReadHandler, PUT: settingsSaveHandler } },
    { pattern: /^\/v1\/events$/u, handlers: { GET: eventsHandler } },
    { pattern: /^\/v1\/tabs\/([^/]+)$/u, handlers: { GET: document } },
    { pattern: /^\/v1\/tabs\/([^/]+)\/refresh$/u, handlers: { POST: refresh } },
    { pattern: /^\/v1\/tabs\/([^/]+)\/open$/u, handlers: { PUT: lend, DELETE: release } },
    { pattern: /^\/v1\/tabs\/([^/]+)\/needs\/([^/]+)\/answer$/u, handlers: { POST: answerHandler } },
    { pattern: /^\/v1\/tabs\/([^/]+)\/needs\/([^/]+)\/reply$/u, handlers: { POST: replyHandler } },
    { pattern: /^\/v1\/tabs\/([^/]+)\/compact$/u, handlers: { POST: compactStartHandler } },
    { pattern: /^\/v1\/tabs\/([^/]+)\/compact-message$/u, handlers: { GET: compactHandler } },
    { pattern: /^\/v1\/tabs\/([^/]+)\/handoff-message$/u, handlers: { GET: handoffHandler } },
];

export const ROUTES: readonly Route[] = routesFor(SYSTEM_PID);

export async function dispatch(call: ApiCall, context: ApiContext, self: Pid = SYSTEM_PID): Promise<void> {
    for (const route of routesFor(self)) {
        const found = route.pattern.exec(call.url.pathname);
        if (found === null) { continue; }
        const verb = call.request.method;
        const handler = isVerb(verb) ? route.handlers[verb] : undefined;
        if (handler === undefined) {
            sendFailure(call.response, 405, 'method-not-allowed');
            return;
        }
        await handler(call, context, found.slice(1).map((each) => must(parseText(each))));
        return;
    }
    sendFailure(call.response, 404, 'not-found');
}
