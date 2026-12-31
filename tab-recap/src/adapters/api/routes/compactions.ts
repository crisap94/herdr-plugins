import { must, parseNonEmptyText, parseText, textOf, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { YES } from '#src/recap/domain/gui-tab-parts.ts';
import { parseCompactionId, parsePaneId, parseTabId, type ScopeId, type SessionKey } from '#src/recap/domain/ids.ts';
import type { CompactionView } from '#src/ports/daemon-commands.ts';
import { isUuid7, type CompactionJson, type CompactionStartJson } from '#src/wire/api/index.ts';
import { answerOf } from '../errors.ts';
import { validated } from '../middleware/body.ts';
import { fail, json } from '../middleware/errors.ts';
import { idempotent } from '../middleware/idempotency.ts';
import type { GroupRoutes, RouteAnswer, RouteHandler } from './types.ts';

const ID: NonEmptyText = must(parseNonEmptyText('id'));
const PREVIEW_LIMIT = 3000;
const PREVIEW_NOTE_LIMIT = 280;

export type FieldName = 'tab' | 'pane' | 'from' | 'to' | 'closed.pane' | 'wait';

export type FieldWhy = 'is not a tab id' | 'is not a pane id' | 'is required' | 'must be a whole number';

export const invalid = (field: FieldName, why: FieldWhy): RouteAnswer => fail('validation', null, new Map([[must(parseNonEmptyText(field)), [must(parseText(why))]]]));

export function compactionJson(view: CompactionView): CompactionJson {
    return { id: view.id, url: `/api/v1/compactions/${view.id}/`, tab: view.tab, pane: view.pane, origin: view.origin, stage: view.stage, reason: view.reason, createdAt: view.createdAt, updatedAt: view.updatedAt, text: view.text };
}

interface Asked {
    readonly tab: ScopeId;
    readonly pane: SessionKey | null;
    readonly note: Text | null;
}

type Reading = { readonly kind: 'asked'; readonly ask: Asked } | { readonly kind: 'refused'; readonly answer: RouteAnswer };

type AskOperation = 'compactions.create' | 'compactions.preview';

function askedOf(operation: AskOperation, body: Text): Reading {
    const read = validated(operation, body);
    if (read.kind === 'refused') { return read; }
    const tab = parseTabId(read.value.tab);
    const pane = read.value.pane === undefined ? null : parsePaneId(read.value.pane);
    if (tab.kind === 'err') { return { kind: 'refused', answer: invalid('tab', 'is not a tab id') }; }
    if (pane !== null && pane.kind === 'err') { return { kind: 'refused', answer: invalid('pane', 'is not a pane id') }; }
    return { kind: 'asked', ask: { tab: tab.value, pane: pane === null ? null : pane.value, note: read.value.note === undefined ? null : must(parseText(read.value.note)) } };
}

const create: RouteHandler = idempotent('compactions.create', async (request, context) => {
    const { commands } = context;
    if (commands === undefined) { return fail('unavailable'); }
    const read = askedOf('compactions.create', request.body);
    if (read.kind === 'refused') { return read.answer; }
    const started = await commands.compact({ ...read.ask, origin: 'operator' });
    return answerOf(started, (value) => {
        const body: CompactionStartJson = { results: value.compactions.map(compactionJson), isAskingNote: value.isAskingNote === YES, text: value.text };
        return json(202, textOf(JSON.stringify(body)));
    });
});

const get: RouteHandler = async (request, context) => {
    const { commands } = context;
    if (commands === undefined) { return fail('unavailable'); }
    const raw = (request.params.get(ID) ?? '').toLowerCase();
    const id = isUuid7(raw) ? parseCompactionId(raw) : null;
    if (id === null || id.kind === 'err') { return fail('unknown-compaction'); }
    return answerOf(await commands.compaction(id.value), (view) => json(200, textOf(JSON.stringify(compactionJson(view)))));
};

const preview: RouteHandler = async (request, context) => {
    const { commands } = context;
    if (commands === undefined) { return fail('unavailable'); }
    const read = askedOf('compactions.preview', request.body);
    if (read.kind === 'refused') { return read.answer; }
    if (read.ask.pane === null) { return invalid('pane', 'is required'); }
    const made = await commands.previewCompaction({ ...read.ask, origin: 'operator' });
    return answerOf(made, (view) => json(200, textOf(JSON.stringify({ tab: view.tab, pane: view.pane, laneKind: view.laneKind, text: view.text, limit: PREVIEW_LIMIT, noteLimit: PREVIEW_NOTE_LIMIT }))));
};

export const compactionsRoutes: GroupRoutes = {
    group: 'compactions',
    handlers: { 'compactions.create': create, 'compactions.get': get, 'compactions.preview': preview },
};
