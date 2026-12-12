import { must, parseText } from '@stateforge-labs/session-ledger';
import { saying } from '#src/recap/domain/saying.ts';
import { parsePaneId } from '#src/recap/domain/ids.ts';
import { compactHandler, compactStartHandler } from '../actions.ts';
import type { Handler } from '../call.ts';
import { API_NOTE_PARAM, API_PANE_PARAM } from '../constants.ts';
import { sendFailure, sendJson, type ApiFailure, type ApiStatus } from '../reply.ts';
import { withTab } from '../tab.ts';
import type { GroupRoutes } from './types.ts';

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

export const compactionsRoutes: GroupRoutes = {
    group: 'compactions',
    handlers: {},
    legacy: [
        { pattern: /^\/v1\/tabs\/([^/]+)\/compact$/u, handlers: { POST: compactStart } },
        { pattern: /^\/v1\/tabs\/([^/]+)\/compact-message$/u, handlers: { GET: compactHandler } },
    ],
};
