import type { Feature } from './features.ts';

export type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';
export type OperationId =
    | 'health' | 'daemon.get' | 'daemon.restart' | 'hosts.list' | 'hosts.get' | 'hosts.update'
    | 'tabs.list' | 'tabs.get' | 'tabs.refresh' | 'tabs.openView' | 'lease.hold' | 'lease.end'
    | 'columns.toggle' | 'columns.toggleAll' | 'needs.answer' | 'needs.reply'
    | 'compactions.create' | 'compactions.preview' | 'compactions.get'
    | 'handoffs.create' | 'handoffs.get' | 'handoffs.preview' | 'handoffs.closedLanes'
    | 'settings.get' | 'settings.update' | 'settings.openEditor' | 'events.list' | 'agent.mcp';
export type CommandName =
    | 'refresh' | 'toggleColumn' | 'compact' | 'curate' | 'handoff' | 'answerNeed' | 'replyToNeed' | 'saveSettings'
    | 'changeHost' | 'restart' | 'openView' | 'openSettingsEditor'
    | 'daemon' | 'hosts' | 'settings' | 'compaction' | 'handoffById' | 'closedLanes' | 'previewCompaction' | 'previewHandoff';
export interface RouteRow {
    readonly id: OperationId;
    readonly method: Method;
    readonly path: string;
    readonly feature: Feature | null;
    readonly command: CommandName | null;
    readonly success: 200 | 202 | 204;
    readonly isHeld: boolean;
    readonly isIdempotent: boolean;
    readonly isOpen: boolean;
}

type RowFields = Omit<RouteRow, 'isHeld' | 'isIdempotent' | 'isOpen'>;
type RowFlags = Partial<Pick<RouteRow, 'isHeld' | 'isIdempotent'>>;

const rowOf = (fields: RowFields, flags: RowFlags = {}): RouteRow => ({ ...fields, isHeld: flags.isHeld === true, isIdempotent: flags.isIdempotent === true, isOpen: fields.id === 'health' });

export const ROUTES: readonly RouteRow[] = [
    rowOf({ id: 'health', method: 'GET', path: '/api/v1/health/', feature: null, command: null, success: 200 }),
    rowOf({ id: 'daemon.get', method: 'GET', path: '/api/v1/daemon/', feature: 'daemon', command: 'daemon', success: 200 }),
    rowOf({ id: 'daemon.restart', method: 'POST', path: '/api/v1/daemon/_/restart/', feature: 'daemon', command: 'restart', success: 202 }),
    rowOf({ id: 'hosts.list', method: 'GET', path: '/api/v1/hosts/', feature: 'hosts', command: 'hosts', success: 200 }),
    rowOf({ id: 'hosts.get', method: 'GET', path: '/api/v1/hosts/{host}/', feature: 'hosts', command: 'hosts', success: 200 }),
    rowOf({ id: 'hosts.update', method: 'PATCH', path: '/api/v1/hosts/{host}/', feature: 'hosts', command: 'changeHost', success: 200 }),
    rowOf({ id: 'tabs.list', method: 'GET', path: '/api/v1/tabs/', feature: 'tabs', command: null, success: 200 }),
    rowOf({ id: 'tabs.get', method: 'GET', path: '/api/v1/tabs/{tab}/', feature: 'tabs', command: null, success: 200 }),
    rowOf({ id: 'tabs.refresh', method: 'POST', path: '/api/v1/tabs/{tab}/_/refresh/', feature: 'tabs', command: 'refresh', success: 202 }),
    rowOf({ id: 'tabs.openView', method: 'POST', path: '/api/v1/tabs/{tab}/_/open-view/', feature: 'tabs', command: 'openView', success: 202 }),
    rowOf({ id: 'lease.hold', method: 'POST', path: '/api/v1/tabs/{tab}/lease/', feature: 'lease', command: null, success: 200 }),
    rowOf({ id: 'lease.end', method: 'DELETE', path: '/api/v1/tabs/{tab}/lease/', feature: 'lease', command: null, success: 204 }),
    rowOf({ id: 'columns.toggle', method: 'POST', path: '/api/v1/tabs/{tab}/_/toggle-column/', feature: 'columns', command: 'toggleColumn', success: 200 }),
    rowOf({ id: 'columns.toggleAll', method: 'POST', path: '/api/v1/tabs/_/toggle-column/', feature: 'columns', command: 'toggleColumn', success: 200 }),
    rowOf({ id: 'needs.answer', method: 'POST', path: '/api/v1/tabs/{tab}/needs/{id}/_/answer/', feature: 'needs', command: 'answerNeed', success: 200 }),
    rowOf({ id: 'needs.reply', method: 'POST', path: '/api/v1/tabs/{tab}/needs/{id}/_/reply/', feature: 'needs', command: 'replyToNeed', success: 202 }, { isIdempotent: true }),
    rowOf({ id: 'compactions.create', method: 'POST', path: '/api/v1/compactions/', feature: 'compactions', command: 'compact', success: 202 }, { isIdempotent: true }),
    rowOf({ id: 'compactions.preview', method: 'POST', path: '/api/v1/compactions/_/preview/', feature: 'compactions', command: 'previewCompaction', success: 200 }),
    rowOf({ id: 'compactions.get', method: 'GET', path: '/api/v1/compactions/{id}/', feature: 'compactions', command: 'compaction', success: 200 }),
    rowOf({ id: 'handoffs.create', method: 'POST', path: '/api/v1/handoffs/', feature: 'handoffs', command: 'handoff', success: 202 }, { isIdempotent: true }),
    rowOf({ id: 'handoffs.get', method: 'GET', path: '/api/v1/handoffs/{id}/', feature: 'handoffs', command: 'handoffById', success: 200 }, { isHeld: true }),
    rowOf({ id: 'handoffs.preview', method: 'POST', path: '/api/v1/handoffs/_/preview/', feature: 'handoffs', command: 'previewHandoff', success: 200 }),
    rowOf({ id: 'handoffs.closedLanes', method: 'GET', path: '/api/v1/tabs/{tab}/closed-lanes/', feature: 'handoffs', command: 'closedLanes', success: 200 }),
    rowOf({ id: 'settings.get', method: 'GET', path: '/api/v1/settings/', feature: 'settings', command: 'settings', success: 200 }),
    rowOf({ id: 'settings.update', method: 'PATCH', path: '/api/v1/settings/', feature: 'settings', command: 'saveSettings', success: 200 }),
    rowOf({ id: 'settings.openEditor', method: 'POST', path: '/api/v1/settings/_/open-editor/', feature: 'settings', command: 'openSettingsEditor', success: 202 }),
    rowOf({ id: 'events.list', method: 'GET', path: '/api/v1/events/', feature: 'events', command: null, success: 200 }, { isHeld: true }),
    rowOf({ id: 'agent.mcp', method: 'POST', path: '/api/v1/agent/mcp/', feature: 'agent', command: null, success: 200 }),
];

export interface LegacyRow {
    readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
    readonly path: string;
    readonly target: OperationId;
}

export const LEGACY_ROUTES: readonly LegacyRow[] = [
    { method: 'GET', path: '/v1/health', target: 'health' },
    { method: 'GET', path: '/v1/index', target: 'tabs.list' },
    { method: 'GET', path: '/v1/settings', target: 'settings.get' },
    { method: 'PUT', path: '/v1/settings', target: 'settings.update' },
    { method: 'GET', path: '/v1/events', target: 'events.list' },
    { method: 'GET', path: '/v1/tabs/{tab}', target: 'tabs.get' },
    { method: 'POST', path: '/v1/tabs/{tab}/refresh', target: 'tabs.refresh' },
    { method: 'PUT', path: '/v1/tabs/{tab}/open', target: 'lease.hold' },
    { method: 'DELETE', path: '/v1/tabs/{tab}/open', target: 'lease.end' },
    { method: 'POST', path: '/v1/tabs/{tab}/needs/{id}/answer', target: 'needs.answer' },
    { method: 'POST', path: '/v1/tabs/{tab}/needs/{id}/reply', target: 'needs.reply' },
    { method: 'POST', path: '/v1/tabs/{tab}/compact', target: 'compactions.create' },
    { method: 'GET', path: '/v1/tabs/{tab}/compact-message', target: 'compactions.preview' },
    { method: 'GET', path: '/v1/tabs/{tab}/handoff-message', target: 'handoffs.preview' },
];
