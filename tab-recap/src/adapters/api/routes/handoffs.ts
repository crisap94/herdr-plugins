import { duration, instant, must, parseNonEmptyText, parseText, textOf, type Duration, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { handoffBytesOf, handoffIdOf } from '#src/adapters/db/handoff-ids.ts';
import type { ClosedSourceIn, HandoffAskIn, HandoffPreviewAskIn, HandoffView } from '#src/ports/daemon-commands.ts';
import { NO, YES } from '#src/recap/domain/gui-tab-parts.ts';
import { parsePaneId, parseTabId, type HandoffId, type ScopeId, type SessionKey } from '#src/recap/domain/ids.ts';
import { HOLD_CAP_SECONDS, isUuid7, type ClosedSourceJson, type HandoffJson } from '#src/wire/api/index.ts';
import { handoffHandler } from '../actions.ts';
import { answerOf } from '../errors.ts';
import { validated } from '../middleware/body.ts';
import { fail, json } from '../middleware/errors.ts';
import { idempotent } from '../middleware/idempotency.ts';
import { tabParam } from '../middleware/path.ts';
import { invalid, type FieldName } from './compactions.ts';
import type { GroupRoutes, RouteAnswer, RouteHandler } from './types.ts';

const ID: NonEmptyText = must(parseNonEmptyText('id'));
const WAIT: NonEmptyText = must(parseNonEmptyText('wait'));
const WHOLE = /^\d{1,9}$/u;

export function uuidOf(id: HandoffId): Text {
    const hex = Buffer.from(handoffBytesOf(id) ?? new Uint8Array(16)).toString('hex');
    return textOf(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`);
}

export const handoffIdFrom = (raw: Text): HandoffId | null => (isUuid7(raw) ? handoffIdOf(Uint8Array.from(Buffer.from(raw.replaceAll('-', ''), 'hex'))) : null);

function handoffJson(view: HandoffView): HandoffJson {
    const id = uuidOf(view.id);
    return { id, url: `/api/v1/handoffs/${id}/`, tab: view.tab, from: view.from, to: view.to, state: view.state, outcome: view.outcome, reason: view.reason, createdAt: view.createdAt, updatedAt: view.updatedAt, text: view.text };
}

type Got<T> = { readonly kind: 'got'; readonly value: T } | { readonly kind: 'refused'; readonly answer: RouteAnswer };

function paneOf(field: FieldName, raw: Text): Got<SessionKey> {
    const parsed = parsePaneId(raw);
    return parsed.kind === 'ok' ? { kind: 'got', value: parsed.value } : { kind: 'refused', answer: invalid(field, 'is not a pane id') };
}

function tabOf(raw: Text): Got<ScopeId> {
    const parsed = parseTabId(raw);
    return parsed.kind === 'ok' ? { kind: 'got', value: parsed.value } : { kind: 'refused', answer: invalid('tab', 'is not a tab id') };
}

function targetOf(raw: Text | undefined): Got<SessionKey | null> {
    return raw === undefined ? { kind: 'got', value: null } : paneOf('to', raw);
}

function closedOf(raw: ClosedSourceJson | undefined): Got<ClosedSourceIn | null> {
    if (raw === undefined) { return { kind: 'got', value: null }; }
    const pane = paneOf('closed.pane', must(parseText(raw.pane)));
    return pane.kind === 'refused' ? pane : { kind: 'got', value: { pane: pane.value, closedAt: instant(raw.closedAt) } };
}

function createdOf(body: Text): Got<HandoffAskIn> {
    const read = validated('handoffs.create', body);
    if (read.kind === 'refused') { return read; }
    const { tab, from, to, note, isRefreshFirst, closed } = read.value;
    const [scope, source, target, shut] = [tabOf(must(parseText(tab))), paneOf('from', must(parseText(from))), paneOf('to', must(parseText(to))), closedOf(closed)];
    if (scope.kind === 'refused') { return scope; }
    if (source.kind === 'refused') { return source; }
    if (target.kind === 'refused') { return target; }
    if (shut.kind === 'refused') { return shut; }
    return { kind: 'got', value: { tab: scope.value, from: source.value, to: target.value, note: note === undefined ? null : must(parseText(note)), isRefreshFirst: isRefreshFirst === true ? YES : NO, closed: shut.value } };
}

const create: RouteHandler = idempotent('handoffs.create', async (request, context) => {
    const { commands } = context;
    if (commands === undefined) { return fail('unavailable'); }
    const read = createdOf(request.body);
    if (read.kind === 'refused') { return read.answer; }
    return answerOf(await commands.handoff(read.value), (view) => json(202, textOf(JSON.stringify(handoffJson(view)))));
});

function waitOf(query: URLSearchParams): Got<Duration | null> {
    const raw = query.get(WAIT);
    if (raw === null) { return { kind: 'got', value: null }; }
    if (!WHOLE.test(raw)) { return { kind: 'refused', answer: invalid('wait', 'must be a whole number') }; }
    return { kind: 'got', value: duration(Math.min(Number(raw), HOLD_CAP_SECONDS) * 1000) };
}

const get: RouteHandler = async (request, context) => {
    const { commands } = context;
    if (commands === undefined) { return fail('unavailable'); }
    const id = handoffIdFrom(request.params.get(ID) ?? must(parseText('')));
    if (id === null) { return fail('unknown-handoff'); }
    const wait = waitOf(request.query);
    if (wait.kind === 'refused') { return wait.answer; }
    return answerOf(await commands.handoffById(id, wait.value, request.gone), (view) => json(200, textOf(JSON.stringify(handoffJson(view)))));
};

function previewOf(body: Text): Got<HandoffPreviewAskIn> {
    const read = validated('handoffs.preview', body);
    if (read.kind === 'refused') { return read; }
    const { tab, from, to, note, closed } = read.value;
    const [scope, source, target, shut] = [tabOf(must(parseText(tab))), paneOf('from', must(parseText(from))), targetOf(to === undefined ? undefined : must(parseText(to))), closedOf(closed)];
    if (scope.kind === 'refused') { return scope; }
    if (source.kind === 'refused') { return source; }
    if (target.kind === 'refused') { return target; }
    if (shut.kind === 'refused') { return shut; }
    return { kind: 'got', value: { tab: scope.value, from: source.value, to: target.value, note: note === undefined ? null : must(parseText(note)), closed: shut.value } };
}

const preview: RouteHandler = async (request, context) => {
    const { commands } = context;
    if (commands === undefined) { return fail('unavailable'); }
    const read = previewOf(request.body);
    if (read.kind === 'refused') { return read.answer; }
    return answerOf(await commands.previewHandoff(read.value), (view) => json(200, textOf(JSON.stringify({ tab: view.tab, from: view.from, to: view.to, text: view.text, info: view.info }))));
};

const closedLanes: RouteHandler = async (request, context) => {
    const { commands } = context;
    const tab = tabParam(request);
    if (commands === undefined) { return fail('unavailable'); }
    if (tab === null) { return fail('unknown-tab'); }
    return answerOf(await commands.closedLanes(tab), (lanes) => json(200, textOf(JSON.stringify({ results: lanes.map((lane) => ({ pane: lane.pane, tab: lane.tab, closedAt: lane.closedAt })) }))));
};

export const handoffsRoutes: GroupRoutes = {
    group: 'handoffs',
    handlers: { 'handoffs.create': create, 'handoffs.get': get, 'handoffs.preview': preview, 'handoffs.closedLanes': closedLanes },
    legacy: [{ pattern: /^\/v1\/tabs\/([^/]+)\/handoff-message$/u, handlers: { GET: handoffHandler } }],
};
