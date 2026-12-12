import { must, parseText, textOf } from '@stateforge-labs/session-ledger';
import { parsePaneId, type ScopeId, type SessionKey } from '#src/recap/domain/ids.ts';
import type { HandoffRead } from '#src/recap/application/handoff-message.ts';
import { handoffHandler } from '../actions.ts';
import { validated } from '../middleware/body.ts';
import { fail, json } from '../middleware/errors.ts';
import { publishedNamed } from '../middleware/path.ts';
import type { GroupRoutes, RouteAnswer, RouteHandler } from './types.ts';

function answerOf(read: HandoffRead, tab: ScopeId, from: SessionKey, to: SessionKey | null): RouteAnswer {
    if (read.kind === 'text') { return json(200, textOf(JSON.stringify({ tab, from, to, text: read.text, info: null }))); }
    if (read.kind === 'unknown') { return fail('unavailable'); }
    if (read.kind === 'unknown-pane') { return fail('unknown-pane'); }
    return read.reason === 'source-unavailable' ? fail('source-unavailable') : fail('handoff-refused', null, must(parseText(read.reason)));
}

const preview: RouteHandler = async (request, context) => {
    const body = validated('handoffs.preview', request.body);
    if (body.kind === 'refused') { return body.answer; }
    const found = publishedNamed(must(parseText(body.value.tab)), context.dir);
    if (found.kind === 'refused') { return found.answer; }
    const from = parsePaneId(body.value.from);
    const target = body.value.to === undefined ? null : parsePaneId(body.value.to);
    if (from.kind === 'err' || target?.kind === 'err') { return fail('unknown-pane'); }
    if (context.engine === undefined) { return fail('unavailable'); }
    const to = target === null ? null : target.value;
    return answerOf(await context.engine.handoffMessage(found.tab, from.value, to), found.tab, from.value, to);
};

export const handoffsRoutes: GroupRoutes = {
    group: 'handoffs',
    handlers: { 'handoffs.preview': preview },
    legacy: [{ pattern: /^\/v1\/tabs\/([^/]+)\/handoff-message$/u, handlers: { GET: handoffHandler } }],
};
