import { must, parseNonEmptyText, parseText, textOf, type NonEmptyText } from '@stateforge-labs/session-ledger';
import type { ScopeId } from '#src/recap/domain/ids.ts';
import { parsePaneId } from '#src/recap/domain/ids.ts';
import { YES } from '#src/recap/domain/gui-tab-parts.ts';
import type { ApiContext } from '../call.ts';
import { answerOf } from '../errors.ts';
import { answerHandler, replyHandler } from '../actions.ts';
import { validated } from '../middleware/body.ts';
import { fail, json, type SuccessStatus } from '../middleware/errors.ts';
import { publishedTab, tabParam } from '../middleware/path.ts';
import type { GroupRoutes, RouteAnswer, RouteHandler, RouteRequest } from './types.ts';

const NEED: NonEmptyText = must(parseNonEmptyText('id'));

const needOf = (id: NonEmptyText, tab: ScopeId, status: SuccessStatus): RouteAnswer => json(status, textOf(JSON.stringify({ id, tab, isOpen: false })));

const idOf = (request: RouteRequest): NonEmptyText | null => {
    const parsed = parseNonEmptyText(request.params.get(NEED) ?? '');
    return parsed.kind === 'ok' ? parsed.value : null;
};

async function answeredBy(context: ApiContext, tab: ScopeId, id: NonEmptyText): Promise<RouteAnswer> {
    if (context.commands !== undefined) {
        return answerOf(await context.commands.answerNeed(tab, id), (view) => json(200, textOf(JSON.stringify({ id: view.id, tab: view.tab, isOpen: view.isOpen === YES }))));
    }
    if (context.engine === undefined) { return fail('unavailable'); }
    const answered = context.engine.answer(tab, id);
    if (answered.kind === 'answered') { return needOf(id, tab, 200); }
    return answered.kind === 'unknown' ? fail('unavailable') : fail(answered.reason);
}

const answer: RouteHandler = (request, context) => {
    const id = idOf(request);
    const found = context.commands === undefined ? publishedTab(request, context.dir) : { kind: 'tab' as const, tab: tabParam(request) };
    if (found.kind === 'refused') { return Promise.resolve(found.answer); }
    if (found.tab === null) { return Promise.resolve(fail('unknown-tab')); }
    return id === null ? Promise.resolve(fail('unknown-need')) : answeredBy(context, found.tab, id);
};

const reply: RouteHandler = async (request, context) => {
    const found = publishedTab(request, context.dir);
    if (found.kind === 'refused') { return found.answer; }
    const id = idOf(request);
    const body = validated('needs.reply', request.body);
    if (body.kind === 'refused') { return body.answer; }
    const pane = parsePaneId(body.value.pane);
    if (id === null || pane.kind === 'err') { return fail('bad-request'); }
    if (context.engine === undefined) { return fail('unavailable'); }
    const sent = await context.engine.reply(found.tab, pane.value, id, must(parseText(body.value.text)));
    if (sent.kind === 'replied') { return needOf(id, found.tab, 202); }
    return sent.kind === 'unknown' ? fail('unavailable') : fail(sent.reason);
};

export const needsRoutes: GroupRoutes = {
    group: 'needs',
    handlers: { 'needs.answer': answer, 'needs.reply': reply },
    legacy: [
        { pattern: /^\/v1\/tabs\/([^/]+)\/needs\/([^/]+)\/answer$/u, handlers: { POST: answerHandler } },
        { pattern: /^\/v1\/tabs\/([^/]+)\/needs\/([^/]+)\/reply$/u, handlers: { POST: replyHandler } },
    ],
};
