import type { OperationId } from './routes.ts';
import type { CompactionAskJson, HandoffAskJson, HandoffPreviewAskJson, HostChangeJson, OpenEditorAskJson, ReplyAskJson, SettingsPatchJson } from './types.ts';

export interface BodyMap {
    readonly 'hosts.update': HostChangeJson;
    readonly 'needs.reply': ReplyAskJson;
    readonly 'compactions.create': CompactionAskJson;
    readonly 'compactions.preview': CompactionAskJson;
    readonly 'handoffs.create': HandoffAskJson;
    readonly 'handoffs.preview': HandoffPreviewAskJson;
    readonly 'settings.update': SettingsPatchJson;
    readonly 'settings.openEditor': OpenEditorAskJson;
}
export type BodyOperation = keyof BodyMap;
export type Body = BodyMap[BodyOperation];
export type BodyDetail = Readonly<Record<string, readonly string[]>>;
export type ParsedBody<T> = { readonly kind: 'ok'; readonly value: T } | { readonly kind: 'invalid'; readonly detail: BodyDetail };

type Leaf = 'id' | 'text' | 'flag' | 'time';
type Presence = 'required' | 'optional';
type Field = { readonly kind: Leaf; readonly presence: Presence } | { readonly kind: 'object'; readonly presence: Presence; readonly shape: Shape };
type Shape = Readonly<Record<string, Field>>;
type Found = Map<string, string[]>;

const BODY_OPERATION_LIST: readonly BodyOperation[] = ['hosts.update', 'needs.reply', 'compactions.create', 'compactions.preview', 'handoffs.create', 'handoffs.preview', 'settings.update', 'settings.openEditor'];
const isObject = (raw: unknown): raw is Readonly<Record<string, unknown>> => typeof raw === 'object' && raw !== null && !Array.isArray(raw);
const id = (presence: Presence): Field => ({ kind: 'id', presence });
const text = (presence: Presence): Field => ({ kind: 'text', presence });
const flag = (presence: Presence): Field => ({ kind: 'flag', presence });

const CHECKS: Readonly<Record<Leaf, (value: unknown) => string | null>> = {
    id: (value) => {
        if (typeof value !== 'string') {
            return 'must be a string';
        }
        return value === '' ? 'must not be empty' : null;
    },
    text: (value) => (typeof value === 'string' ? null : 'must be a string'),
    flag: (value) => (typeof value === 'boolean' ? null : 'must be true or false'),
    time: (value) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? null : 'must be a whole number of milliseconds'),
};

const CLOSED: Shape = { pane: id('required'), closedAt: { kind: 'time', presence: 'required' } };
const SHAPES: Readonly<Record<Exclude<BodyOperation, 'settings.update'>, Shape>> = {
    'hosts.update': { isOn: flag('optional'), socket: id('optional') },
    'needs.reply': { pane: id('required'), text: text('required') },
    'compactions.create': { tab: id('required'), pane: id('optional'), note: text('optional') },
    'compactions.preview': { tab: id('required'), pane: id('optional'), note: text('optional') },
    'handoffs.create': { tab: id('required'), from: id('required'), to: id('required'), note: text('optional'), isRefreshFirst: flag('optional'), closed: { kind: 'object', presence: 'optional', shape: CLOSED } },
    'handoffs.preview': { tab: id('required'), from: id('required'), to: id('optional'), note: text('optional'), closed: { kind: 'object', presence: 'optional', shape: CLOSED } },
    'settings.openEditor': { tab: id('optional') },
};

const add = (found: Found, key: string, message: string): void => {
    found.set(key, [...(found.get(key) ?? []), message]);
};

function checkField(found: Found, key: string, field: Field, value: unknown): void {
    if (field.kind === 'object') {
        checkShape(found, `${key}.`, field.shape, value);
        return;
    }
    const message = CHECKS[field.kind](value);
    if (message !== null) {
        add(found, key, message);
    }
}

function checkShape(found: Found, prefix: string, shape: Shape, raw: unknown): void {
    if (!isObject(raw)) {
        add(found, prefix === '' ? 'body' : prefix.slice(0, -1), 'must be a JSON object');
        return;
    }
    for (const [name, field] of Object.entries(shape)) {
        const value = raw[name];
        if (value === undefined) {
            if (field.presence === 'required') {
                add(found, `${prefix}${name}`, 'is required');
            }
            continue;
        }
        checkField(found, `${prefix}${name}`, field, value);
    }
    for (const name of Object.keys(raw)) {
        if (!Object.hasOwn(shape, name)) {
            add(found, `${prefix}${name}`, 'is not a field of this body');
        }
    }
}

function checkPatch(found: Found, raw: unknown): void {
    if (!isObject(raw)) {
        add(found, 'body', 'must be a JSON object');
        return;
    }
    for (const [name, value] of Object.entries(raw)) {
        if (typeof value !== 'string') {
            add(found, name, 'must be a string');
        }
    }
}

export const isBodyOperation = (operation: OperationId): operation is BodyOperation => BODY_OPERATION_LIST.some((each) => each === operation);

function shapeOf(operation: BodyOperation): Shape | null {
    return operation === 'settings.update' ? null : SHAPES[operation];
}

function isBody(operation: BodyOperation, raw: unknown, found: Found): raw is Body {
    const shape = shapeOf(operation);
    if (shape === null) {
        checkPatch(found, raw);
    } else {
        checkShape(found, '', shape, raw);
    }
    return found.size === 0;
}

export function parseBody<K extends BodyOperation>(operation: K, raw: unknown): ParsedBody<BodyMap[K]>;
export function parseBody(operation: BodyOperation, raw: unknown): ParsedBody<Body> {
    const found: Found = new Map();
    return isBody(operation, raw, found) ? { kind: 'ok', value: raw } : { kind: 'invalid', detail: Object.fromEntries(found) };
}
