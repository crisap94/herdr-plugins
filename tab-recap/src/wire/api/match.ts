import type { Method, OperationId, RouteRow } from './routes.ts';
import { ROUTES } from './routes.ts';

export type RouteParams = Readonly<Record<string, string>>;
export type RouteMatch =
    | { readonly kind: 'matched'; readonly route: RouteRow; readonly params: RouteParams }
    | { readonly kind: 'method-not-allowed'; readonly allowed: readonly Method[] }
    | { readonly kind: 'not-found' };
export type PathAnswer =
    | { readonly kind: 'path'; readonly path: string }
    | { readonly kind: 'missing'; readonly param: string };

interface Template {
    readonly route: RouteRow;
    readonly pattern: RegExp;
    readonly names: readonly string[];
}

const PARAM = /\{(\w+)\}/gu;
const SEGMENT = '([^/]+)';

const TEMPLATES: readonly Template[] = ROUTES.map((route) => ({
    route,
    pattern: new RegExp(`^${route.path.replace(/\/$/u, '').replace(PARAM, SEGMENT)}/?$`, 'u'),
    names: [...route.path.matchAll(PARAM)].map((found) => found[1] ?? ''),
}));

function paramsOf(template: Template, pathname: string): RouteParams | null {
    const found = template.pattern.exec(pathname);
    if (found === null) {
        return null;
    }
    const params: Record<string, string> = {};
    for (const [index, name] of template.names.entries()) {
        try {
            params[name] = decodeURIComponent(found[index + 1] ?? '');
        } catch {
            return null;
        }
    }
    return params;
}

export function matchRoute(method: string, pathname: string): RouteMatch {
    const reached = TEMPLATES.flatMap((template) => {
        const params = paramsOf(template, pathname);
        return params === null ? [] : [{ route: template.route, params }];
    });
    const exact = reached.find((each) => each.route.method === method);
    if (exact !== undefined) {
        return { kind: 'matched', route: exact.route, params: exact.params };
    }
    return reached.length === 0 ? { kind: 'not-found' } : { kind: 'method-not-allowed', allowed: [...new Set(reached.map((each) => each.route.method))] };
}

export function pathOf(id: OperationId, params: RouteParams = {}): PathAnswer {
    const template = TEMPLATES.find((each) => each.route.id === id);
    let path = template?.route.path ?? '/';
    for (const name of template?.names ?? []) {
        const value = params[name];
        if (value === undefined || value === '') {
            return { kind: 'missing', param: name };
        }
        path = path.replace(`{${name}}`, () => encodeURIComponent(value));
    }
    return { kind: 'path', path };
}
