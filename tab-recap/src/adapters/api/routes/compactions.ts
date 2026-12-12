import { must, parseNonEmptyText, parseText, textOf } from '@stateforge-labs/session-ledger';
import { saying } from '#src/recap/domain/saying.ts';
import { parsePaneId } from '#src/recap/domain/ids.ts';
import { compactHandler, compactStartHandler } from '../actions.ts';
import type { Handler } from '../call.ts';
import { API_NOTE_PARAM, API_PANE_PARAM } from '../constants.ts';
import { sendFailure, sendJson, type ApiFailure, type ApiStatus } from '../reply.ts';
import { withTab } from '../tab.ts';
import { validated } from '../middleware/body.ts';
import { fail, json } from '../middleware/errors.ts';
import { publishedNamed } from '../middleware/path.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Directory, Text } from '@stateforge-labs/session-ledger';
import { parseGuiIndex } from '#src/recap/domain/gui-index.ts';
import type { ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import { INDEX_FILE } from '../../desktop/constants.ts';
import type { GroupRoutes, RouteHandler } from './types.ts';

const UNKNOWN_KIND: Text = must(parseText('unknown'));

const QUEUED = must(parseText('{"queued":true}'));

type Refusal = 'note-too-long' | 'unknown-tab' | 'unknown-pane' | 'not-a-lane' | 'unsupported';

function wordOf(reason: Refusal): ApiFailure {
    if (reason === 'not-a-lane') { return 'unknown-pane'; }
    return reason === 'unsupported' ? 'bad-request' : reason;
}

const statusOf = (word: ApiFailure): ApiStatus => (word === 'unknown-tab' || word === 'unknown-pane' ? 404 : 400);

const compactStart: Handler = withTab(async (tab, call, context, params) => {
    const { commands } = context;
    if (commands === undefined) { return compactStartHandler(call, context, params); }
    const pane = parsePaneId(call.url.searchParams.get(API_PANE_PARAM));
    if (pane.kind !== 'ok') { return sendFailure(call.response, 400, 'bad-request'); }
    const started = await commands.compact({ tab, pane: pane.value, note: must(parseText(call.url.searchParams.get(API_NOTE_PARAM) ?? '')), origin: 'operator' });
    if (started.kind === 'ok') { return sendJson(call.response, 202, QUEUED); }
    if (started.kind === 'refused') { return sendFailure(call.response, statusOf(wordOf(started.reason)), wordOf(started.reason)); }
    sendFailure(call.response, 500, 'internal', must(parseText(saying(started.why))));
});

function laneKindOf(dir: Directory, tab: ScopeId, pane: SessionKey): Text {
    try {
        const parsed = parseGuiIndex(JSON.parse(readFileSync(join(dir, INDEX_FILE), 'utf8')));
        const lanes = parsed.kind === 'ok' ? (parsed.value.find((row) => row.tab === tab)?.lanes ?? []) : [];
        const agent = lanes.find((lane) => lane.terminal === pane)?.agent;
        return agent === undefined ? UNKNOWN_KIND : must(parseText(agent));
    } catch {
        return UNKNOWN_KIND;
    }
}

const PREVIEW_LIMIT = 3000;
const PREVIEW_NOTE_LIMIT = 280;

const preview: RouteHandler = async (request, context) => {
    const body = validated('compactions.preview', request.body);
    if (body.kind === 'refused') { return body.answer; }
    const found = publishedNamed(must(parseText(body.value.tab)), context.dir);
    if (found.kind === 'refused') { return found.answer; }
    const pane = parsePaneId(body.value.pane ?? '');
    if (pane.kind === 'err') { return fail('validation', null, new Map([[must(parseNonEmptyText('pane')), [must(parseText('is required'))]]])); }
    if (context.engine === undefined) { return fail('unavailable'); }
    const made = context.engine.compactMessage(found.tab, pane.value, must(parseText(body.value.note ?? '')));
    if (made.kind === 'refused') { return fail(made.reason); }
    return json(200, textOf(JSON.stringify({ tab: found.tab, pane: pane.value, laneKind: laneKindOf(context.dir, found.tab, pane.value), text: made.text, limit: PREVIEW_LIMIT, noteLimit: PREVIEW_NOTE_LIMIT })));
};

export const compactionsRoutes: GroupRoutes = {
    group: 'compactions',
    handlers: { 'compactions.preview': preview },
    legacy: [
        { pattern: /^\/v1\/tabs\/([^/]+)\/compact$/u, handlers: { POST: compactStart } },
        { pattern: /^\/v1\/tabs\/([^/]+)\/compact-message$/u, handlers: { GET: compactHandler } },
    ],
};
