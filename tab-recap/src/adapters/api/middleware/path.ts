import type { IncomingMessage } from 'node:http';
import { must, parseNonEmptyText, parseText, type Directory, type NonEmptyText, type Text } from '@stateforge-labs/session-ledger';
import { NO, YES, type Flag } from '#src/recap/domain/gui-tab-parts.ts';
import { parseTabId, type ScopeId } from '#src/recap/domain/ids.ts';
import { matchRoute, type RouteMatch } from '#src/wire/api/index.ts';
import { listed } from '../known.ts';
import type { RouteAnswer, RouteRequest } from '../routes/types.ts';
import { fail } from './errors.ts';

export type Target = { readonly kind: 'legacy' } | { readonly kind: 'api'; readonly match: RouteMatch };

export type Tabbed = { readonly kind: 'tab'; readonly tab: ScopeId } | { readonly kind: 'refused'; readonly answer: RouteAnswer };

const TAB: NonEmptyText = must(parseNonEmptyText('tab'));
const API_ROOT = '/api/';
const OPEN_PATHS: ReadonlySet<string> = new Set(['/api/v1/health', '/api/v1/health/', '/v1/health']);

export function pathnameOf(request: IncomingMessage): Text {
    return must(parseText((request.url ?? '/').split('?')[0] ?? '/'));
}

export function isLegacy(pathname: Text): Flag {
    return pathname.startsWith(API_ROOT) ? NO : YES;
}

export function isOpenPath(method: Text, pathname: Text): Flag {
    return method === 'GET' && OPEN_PATHS.has(pathname) ? YES : NO;
}

export function targetOf(method: Text, pathname: Text): Target {
    return isLegacy(pathname) === YES ? { kind: 'legacy' } : { kind: 'api', match: matchRoute(method, pathname) };
}

export function tabParam(request: RouteRequest): ScopeId | null {
    const parsed = parseTabId(request.params.get(TAB) ?? '');
    return parsed.kind === 'ok' ? parsed.value : null;
}

export function publishedNamed(raw: Text, dir: Directory): Tabbed {
    const parsed = parseTabId(raw);
    if (parsed.kind === 'err' || listed(dir, parsed.value) === NO) { return { kind: 'refused', answer: fail('unknown-tab') }; }
    return { kind: 'tab', tab: parsed.value };
}

export const publishedTab = (request: RouteRequest, dir: Directory): Tabbed => publishedNamed(must(parseText(request.params.get(TAB) ?? '')), dir);
