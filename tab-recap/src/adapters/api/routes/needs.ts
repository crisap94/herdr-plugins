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
import { idempotent } from '../middleware/idempotency.ts';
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

const PANE: NonEmptyText = must(parseNonEmptyText('pane'));

const reply: RouteHandler = idempotent('needs.reply', async (request, context) => {
    const { commands } = context;
    const tab = tabParam(request);
    const id = idOf(request);
    if (commands === undefined) { return fail('unavailable'); }
    if (tab === null) { return fail('unknown-tab'); }
    if (id === null) { return fail('unknown-need'); }
    const body = validated('needs.reply', request.body);
    if (body.kind === 'refused') { return body.answer; }
    const pane = parsePaneId(body.value.pane);
    if (pane.kind === 'err') { return fail('validation', null, new Map([[PANE, [must(parseText('is not a pane id'))]]])); }
    const sent = await commands.replyToNeed({ tab, need: id, pane: pane.value, text: must(parseText(body.value.text)) });
    return answerOf(sent, (view) => needOf(view.id, view.tab, 202));
}, { onServerFailure: 'keep-5xx', words: ['typing-busy', 'blocked'] });

export const needsRoutes: GroupRoutes = {
    group: 'needs',
    handlers: { 'needs.answer': answer, 'needs.reply': reply },
    legacy: [
        { pattern: /^\/v1\/tabs\/([^/]+)\/needs\/([^/]+)\/answer$/u, handlers: { POST: answerHandler } },
        { pattern: /^\/v1\/tabs\/([^/]+)\/needs\/([^/]+)\/reply$/u, handlers: { POST: replyHandler } },
    ],
};
