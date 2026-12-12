import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { API_PREFIX, errorJson, FEATURES, type ErrorWord, type Feature } from '#src/wire/api/index.ts';
import { GUI_DIR, world } from './herdr.ts';

interface Hold {
    readonly res: ServerResponse;
    readonly since: number;
    readonly fresh: boolean;
}

export interface Call {
    readonly method: string;
    readonly path: string;
    readonly auth: string;
    readonly key: string;
    body: string;
}

export interface Failure {
    readonly status: number;
    readonly error: string;
    readonly detail?: string;
}

export interface SettingsAnswer {
    readonly status: number;
    readonly body: unknown;
}

export type ApiMode = 'old' | 'new';

export interface FakeApiOptions {
    readonly mode?: ApiMode;
    readonly aliases?: boolean;
}

export type Route = 'answer' | 'compact' | 'handoff' | 'compactRun' | 'reply';

const JSON_TYPE = { 'Content-Type': 'application/json' };
const DISCOVERY = `${GUI_DIR}/api.json`;
const WAIT = 5_000;
const NEW_HEALTH = `${API_PREFIX}health/`;
const LEGACY_HEALTH = '/v1/health';
const NEW_TAB = /^\/api\/v1\/tabs\/([^/]+)\/(.*)$/u;

function fieldOf(fields: Record<string, unknown>, name: string): string {
    const value = fields[name];
    return typeof value === 'string' ? value : '';
}

function featureOf(path: string): Feature {
    const rest = path.slice(API_PREFIX.length);
    const word = rest.split('/')[0] ?? '';
    if (word === 'tabs' && rest.includes('/lease/')) {
        return 'lease';
    }
    if (word === 'tabs' && rest.includes('/needs/')) {
        return 'needs';
    }
    return (FEATURES as readonly string[]).includes(word) ? (word as Feature) : 'tabs';
}
export async function until(done: () => boolean, label = 'condition'): Promise<void> {
    const started = process.hrtime.bigint();
    while (!done()) {
        if (Number(process.hrtime.bigint() - started) / 1e6 > WAIT) {
            throw new Error(`timed out waiting for ${label}`);
        }
        await new Promise<void>((resume) => { setTimeout(resume, 5); });
    }
}

export class FakeApi {
    readonly token = randomBytes(32).toString('hex');
    readonly mode: ApiMode;
    readonly aliases: boolean;
    features: Feature[] = [...FEATURES];
    readonly calls: Call[] = [];
    readonly holds: Hold[] = [];
    seq = 0;
    startedAt = 1_700_000_000_000 + Math.floor(Math.random() * 1e9);
    epoch = this.startedAt;
    pid = process.pid;
    index: string | null = null;
    tabs = new Map<string, string>();
    resetNext = false;
    status = 200;
    eventsStatus = 200;
    slowDocs: { body: string; ms: number }[] = [];
    failing: Record<Route, Failure | null> = { answer: null, compact: null, handoff: null, compactRun: null, reply: null };
    replied: string[] = [];
    answered: string[] = [];
    closeOnAnswer = true;
    dropAfterAnswer = false;
    dropNext = 0;
    dropPosts = false;
    unauthorizedNext = 0;
    answerDelay = 0;
    slowCompact: number[] = [];
    slowHandoff: number[] = [];
    compactText: ((pane: string, note: string) => string) | null = null;
    settingsReply: ((method: string, sent: unknown) => SettingsAnswer) | null = null;
    settingsNew: ((method: string, sent: unknown) => SettingsAnswer) | null = null;
    settingsSent: unknown[] = [];
    healthFailures = 0;
    restarts = 0;
    restartFailure: Failure | null = null;
    leaseFailure: Failure | null = null;
    compacted: unknown[] = [];
    previews: unknown[] = [];
    replyKeys: string[] = [];
    inflight = 0;
    peak = 0;
    private readonly events: { seq: number; topic: string; tab: string | null }[] = [];
    private readonly server: Server;
    private compactGate: Promise<void> | null = null;
    private tabGate: Promise<void> | null = null;

    private constructor(mode: ApiMode, aliases: boolean) {
        this.mode = mode;
        this.aliases = aliases;
        this.server = createServer((req, res) => { this.handle(req, res); });
    }

    static async start(options: FakeApiOptions = {}): Promise<FakeApi> {
        const api = new FakeApi(options.mode ?? 'old', options.aliases ?? (options.mode ?? 'old') === 'old');
        await new Promise<void>((ready) => { api.server.listen(0, '127.0.0.1', ready); });
        return api;
    }

    get port(): number {
        const address = this.server.address();
        return (address as AddressInfo).port;
    }

    advertise(token: string = this.token, claim: { pid?: number; startedAt?: number } = {}): void {
        world.files.set(DISCOVERY, JSON.stringify({ version: 1, port: this.port, token, pid: claim.pid ?? this.pid, startedAt: claim.startedAt ?? this.startedAt }));
    }

    publish(topic: string, tab: string | null = null): void {
        this.seq += 1;
        this.events.push({ seq: this.seq, topic, tab });
        this.release();
    }

    count(prefix: string): number {
        return this.calls.filter((call) => call.path.startsWith(prefix)).length;
    }

    holdCompact(): () => void {
        let release: (() => void) | undefined;
        this.compactGate = new Promise<void>((resolve) => { release = resolve; });
        return (): void => { release?.(); };
    }

    holdTabs(): () => void {
        let release: (() => void) | undefined;
        this.tabGate = new Promise<void>((resolve) => { release = resolve; });
        return (): void => { this.tabGate = null; release?.(); };
    }

    async stop(): Promise<void> {
        this.server.closeAllConnections();
        await new Promise<void>((done) => { this.server.close(() => { done(); }); });
    }

    private release(): void {
        for (const hold of this.holds.splice(0)) {
            this.answer(hold.res, hold.since, hold.fresh);
        }
    }

    private answer(res: ServerResponse, since: number, fresh: boolean): void {
        const later = this.events.filter((one) => one.seq > since);
        const stale = since > this.seq;
        const events = stale ? [] : later.map((one) => ({ seq: one.seq, topic: one.topic, tab: one.tab, at: 0 }));
        const reset = stale || this.resetNext;
        this.resetNext = false;
        res.writeHead(200, JSON_TYPE).end(JSON.stringify(fresh ? { results: events, seq: this.seq, epoch: this.epoch, isReset: reset } : { seq: this.seq, epoch: this.epoch, reset, events }));
    }

    private poll(res: ServerResponse, query: URLSearchParams, fresh: boolean): void {
        const since = Number(query.get('since'));
        const waiting = !this.resetNext && since <= this.seq && !this.events.some((one) => one.seq > since);
        if (!waiting) {
            this.answer(res, since, fresh);
            return;
        }
        this.holds.push({ res, since, fresh });
        res.on('close', () => { this.holds.splice(0, this.holds.length, ...this.holds.filter((one) => one.res !== res)); });
    }

    private tab(res: ServerResponse, name: string): void {
        if (this.tabGate !== null) {
            void this.tabGate.then(() => this.tab(res, name));
            return;
        }
        const slow = this.slowDocs.shift();
        if (slow !== undefined) {
            setTimeout(() => { res.writeHead(200, JSON_TYPE).end(slow.body); }, slow.ms);
            return;
        }
        const body = this.tabs.get(decodeURIComponent(name)) ?? null;
        res.writeHead(body === null ? 404 : 200, JSON_TYPE).end(body ?? JSON.stringify({ error: 'unknown-tab' }));
    }

    private fail(res: ServerResponse, route: Route): boolean {
        const failure = this.failing[route];
        if (failure === null) {
            return false;
        }
        res.writeHead(failure.status, JSON_TYPE).end(JSON.stringify(failure.detail === undefined ? { error: failure.error } : { error: failure.error, detail: failure.detail }));
        return true;
    }

    private close(tab: string, id: string): void {
        const doc = JSON.parse(this.tabs.get(tab) ?? 'null') as { tasks?: { facts?: { id: string; state: string }[] }[] } | null;
        doc?.tasks?.forEach((task) => task.facts?.filter((one) => one.id === id).forEach((one) => { one.state = 'closed'; }));
        this.tabs.set(tab, JSON.stringify(doc));
        this.publish('tab', tab);
    }

    private answerNeed(res: ServerResponse, tab: string, id: string): void {
        if (this.fail(res, 'answer')) {
            return;
        }
        setTimeout(() => {
            this.answered.push(`${tab}:${id}`);
            if (this.closeOnAnswer) {
                this.close(tab, id);
            }
            if (this.dropAfterAnswer) {
                res.socket?.destroy();
                return;
            }
            res.writeHead(200, JSON_TYPE).end(JSON.stringify({ answered: true, id }));
        }, this.answerDelay);
    }

    private typed(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams): boolean {
        const reply = /^\/v1\/tabs\/([^/]+)\/needs\/([^/]+)\/reply$/.exec(path);
        if (req.method !== 'POST') {
            return false;
        }
        if (path.endsWith('/compact')) {
            this.compactRun(res);
        } else if (reply) {
            this.replyNeed(res, decodeURIComponent(reply[1] ?? ''), decodeURIComponent(reply[2] ?? ''), query);
        } else {
            return false;
        }
        return true;
    }

    private compactRun(res: ServerResponse): void {
        if (!this.fail(res, 'compactRun')) {
            res.writeHead(202, JSON_TYPE).end('{"queued":true}');
        }
    }

    private replyNeed(res: ServerResponse, tab: string, id: string, query: URLSearchParams): void {
        if (this.fail(res, 'reply')) {
            return;
        }
        const text = query.get('text');
        if (text === null || text.trim() === '') {
            res.writeHead(400, JSON_TYPE).end(JSON.stringify({ error: text === null ? 'bad-request' : 'empty-reply' }));
            return;
        }
        this.replied.push(`${tab}:${id}:${query.get('pane') ?? ''}:${query.get('text') ?? ''}`);
        this.close(tab, id);
        res.writeHead(202, JSON_TYPE).end(JSON.stringify({ replied: true, id }));
    }

    private messageBody(route: Route, query: URLSearchParams): Record<string, unknown> {
        const pane = query.get('pane') ?? query.get('from') ?? '';
        if (route !== 'compact') {
            return { kind: 'handoff', text: `Handoff from ${pane} to ${query.get('to') ?? ''}` };
        }
        const note = query.get('note') ?? '';
        return { kind: 'guidance', text: this.compactText?.(pane, note) ?? `Guidance for ${pane}: ${note}`, limit: 3000, noteLimit: 280, model: false };
    }

    private message(res: ServerResponse, route: Route, query: URLSearchParams): void {
        if (this.fail(res, route)) {
            return;
        }
        const body = this.messageBody(route, query);
        const delay = route === 'compact' ? this.slowCompact.shift() : this.slowHandoff.shift();
        this.inflight += 1;
        this.peak = Math.max(this.peak, this.inflight);
        const send = (): void => {
            setTimeout(() => {
                this.inflight -= 1;
                res.writeHead(200, JSON_TYPE).end(JSON.stringify(body));
            }, delay ?? 0);
        };
        if (route === 'compact' && this.compactGate !== null) {
            void this.compactGate.then(send);
        } else {
            send();
        }
    }

    private plain(res: ServerResponse, path: string): boolean {
        if (path === NEW_HEALTH && this.healthFailures > 0) {
            this.healthFailures -= 1;
            res.writeHead(500, JSON_TYPE).end('{"error":"broken"}');
            return true;
        }
        if (path === NEW_HEALTH) {
            res.writeHead(200, JSON_TYPE).end(JSON.stringify({ isOk: true, version: 1, plugin: '0.0.0', pid: this.pid, startedAt: this.startedAt, seq: this.seq, features: this.features }));
            return true;
        }
        if (path === '/v1/health') {
            res.writeHead(200, JSON_TYPE).end(JSON.stringify({ ok: true, version: 1, pid: this.pid, startedAt: this.startedAt, seq: this.seq }));
            return true;
        }
        if (path === '/v1/index') {
            res.writeHead(200, JSON_TYPE).end(this.index ?? world.files.get(`${GUI_DIR}/index.json`) ?? '{}');
            return true;
        }
        return false;
    }

    private stream(res: ServerResponse, query: URLSearchParams, fresh = false): void {
        if (this.eventsStatus !== 200) {
            res.writeHead(this.eventsStatus, JSON_TYPE).end('{"error":"broken"}');
            return;
        }
        this.poll(res, query, fresh);
    }

    private route(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams, body: string): void {
        const tab = /^\/v1\/tabs\/([^/]+)$/.exec(path)?.[1];
        if (this.plain(res, path) || this.guided(req, res, path, query) || this.typed(req, res, path, query)) {
            return;
        }
        if (path === '/v1/settings') {
            this.settingsRoute(req, res, body);
        } else if (tab !== undefined) {
            this.tab(res, tab);
        } else if (path === '/v1/events') {
            this.stream(res, query);
        } else {
            this.mutate(req, res);
        }
    }

    private settingsRoute(req: IncomingMessage, res: ServerResponse, raw: string): void {
        const sent: unknown = raw === '' ? null : JSON.parse(raw);
        if (req.method === 'PUT') {
            this.settingsSent.push(sent);
        }
        const answer = this.settingsReply?.(req.method ?? '', sent) ?? { status: 404, body: { error: 'not-found' } };
        res.writeHead(answer.status, JSON_TYPE).end(JSON.stringify(answer.body));
    }

    private guided(req: IncomingMessage, res: ServerResponse, path: string, query: URLSearchParams): boolean {
        const answer = /^\/v1\/tabs\/([^/]+)\/needs\/([^/]+)\/answer$/.exec(path);
        const message = /^\/v1\/tabs\/([^/]+)\/(compact|handoff)-message$/.exec(path);
        if (answer && req.method === 'POST') {
            this.answerNeed(res, decodeURIComponent(answer[1] ?? ''), decodeURIComponent(answer[2] ?? ''));
        } else if (message && req.method === 'GET') {
            this.message(res, message[2] === 'compact' ? 'compact' : 'handoff', query);
        } else {
            return false;
        }
        return true;
    }

    private mutate(req: IncomingMessage, res: ServerResponse): void {
        if (req.method === 'POST') {
            res.writeHead(202, JSON_TYPE).end('{"queued":true}');
        } else if (req.method === 'PUT' || req.method === 'DELETE') {
            res.writeHead(204).end();
        } else {
            res.writeHead(404, JSON_TYPE).end('{"error":"not-found"}');
        }
    }

    private denied(res: ServerResponse, auth: string, fresh: boolean): boolean {
        const refusal = fresh ? JSON.stringify(errorJson('unauthorized', 'unauthorized')) : '{"error":"unauthorized"}';
        if (auth !== (fresh ? this.token : `Bearer ${this.token}`)) {
            res.writeHead(401, JSON_TYPE).end(refusal);
        } else if (this.status !== 200) {
            res.writeHead(this.status, JSON_TYPE).end('{"error":"broken"}');
        } else if (this.unauthorizedNext > 0) {
            this.unauthorizedNext -= 1;
            res.writeHead(401, JSON_TYPE).end(refusal);
        } else {
            return false;
        }
        return true;
    }

    private dropped(req: IncomingMessage, res: ServerResponse): boolean {
        if (this.dropPosts && req.method === 'POST') {
            res.socket?.destroy();
            return true;
        }
        if (this.dropNext > 0) {
            this.dropNext -= 1;
            res.socket?.destroy();
            return true;
        }
        return false;
    }

    private authOf(req: IncomingMessage, fresh: boolean): string {
        const header = fresh ? req.headers['x-auth-token'] : req.headers.authorization;
        return (Array.isArray(header) ? header[0] : header) ?? '';
    }

    private handle(req: IncomingMessage, res: ServerResponse): void {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const fresh = url.pathname.startsWith(API_PREFIX);
        const key = req.headers['idempotency-key'];
        const call: Call = { method: req.method ?? '', path: `${url.pathname}${url.search}`, auth: this.authOf(req, fresh), key: (Array.isArray(key) ? key[0] : key) ?? '', body: '' };
        this.calls.push(call);
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => { chunks.push(chunk); });
        req.on('end', () => {
            call.body = Buffer.concat(chunks).toString('utf8');
            this.dispatch(req, res, url, call, fresh);
        });
    }

    private dispatch(req: IncomingMessage, res: ServerResponse, url: URL, call: Call, fresh: boolean): void {
        if (fresh === (this.mode === 'old') && (fresh || !this.aliases)) {
            res.writeHead(404, JSON_TYPE).end('{"error":"not-found"}');
            return;
        }
        const open = url.pathname === LEGACY_HEALTH || url.pathname === NEW_HEALTH;
        if (!open && (this.denied(res, call.auth, fresh) || this.dropped(req, res))) {
            return;
        }
        if (fresh) {
            this.fresh(req, res, url, call);
        } else {
            this.route(req, res, url.pathname, url.searchParams, call.body);
        }
    }

    private refuse(res: ServerResponse, status: number, word: ErrorWord, detail?: string): void {
        res.writeHead(status, JSON_TYPE).end(JSON.stringify(errorJson(word, word, detail)));
    }

    private failed(res: ServerResponse, route: Route): boolean {
        const failure = this.failing[route];
        if (failure === null) {
            return false;
        }
        this.refuse(res, failure.status, failure.error as ErrorWord, failure.detail);
        return true;
    }

    private bodyOf(call: Call, res: ServerResponse): Record<string, unknown> | null {
        try {
            const parsed: unknown = call.body === '' ? {} : JSON.parse(call.body);
            if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
                return Object.fromEntries(Object.entries(parsed));
            }
        } catch {
            this.refuse(res, 400, 'bad-request');
            return null;
        }
        this.refuse(res, 400, 'validation');
        return null;
    }

    private fresh(req: IncomingMessage, res: ServerResponse, url: URL, call: Call): void {
        const path = url.pathname;
        const method = req.method ?? '';
        if (path === NEW_HEALTH) {
            this.plain(res, path);
            return;
        }
        const served = this.features.includes(featureOf(path)) && (this.restartFresh(res, path, method) || this.tabsFresh(res, url, method, call) || this.settingsFresh(res, path, method, call) || this.workFresh(res, path, method, call));
        if (!served) {
            this.refuse(res, 404, 'not-found');
        }
    }

    private restartFresh(res: ServerResponse, path: string, method: string): boolean {
        if (path !== `${API_PREFIX}daemon/_/restart/` || method !== 'POST') {
            return false;
        }
        const failure = this.restartFailure;
        if (failure !== null) {
            this.refuse(res, failure.status, failure.error as ErrorWord, failure.detail);
            return true;
        }
        this.restarts += 1;
        res.writeHead(202, JSON_TYPE).end(JSON.stringify({ pid: this.pid, plugin: '0.0.0', startedAt: this.startedAt, beatAt: this.startedAt, state: 'stopping', slots: {} }));
        return true;
    }

    private rows(): Record<string, unknown>[] {
        const index = JSON.parse(this.index ?? world.files.get(`${GUI_DIR}/index.json`) ?? '{}') as { tabs?: Record<string, unknown>[] };
        return (index.tabs ?? []).map((row) => Object.assign({}, row, { id: row['tab'], url: `/api/v1/tabs/${encodeURIComponent(fieldOf(row, 'tab'))}/`, host: 'desktop', isColumnHidden: false, updatedAt: 0 }));
    }

    private tabsFresh(res: ServerResponse, url: URL, method: string, call: Call): boolean {
        const path = url.pathname;
        if (path === `${API_PREFIX}tabs/` && method === 'GET') {
            res.writeHead(200, JSON_TYPE).end(JSON.stringify({ results: this.rows() }));
            return true;
        }
        if (path === `${API_PREFIX}events/` && method === 'GET') {
            this.stream(res, url.searchParams, true);
            return true;
        }
        const found = NEW_TAB.exec(path);
        return found === null ? false : this.tabFresh(res, decodeURIComponent(found[1] ?? ''), found[2] ?? '', method, call);
    }

    private tabFresh(res: ServerResponse, tab: string, rest: string, method: string, call: Call): boolean {
        if (rest === '' && method === 'GET') {
            this.tab(res, encodeURIComponent(tab));
        } else if (rest === '_/refresh/' && method === 'POST') {
            res.writeHead(202, JSON_TYPE).end(JSON.stringify({ tab, isQueued: true }));
        } else if (rest === 'lease/' && (method === 'POST' || method === 'DELETE')) {
            this.lease(res, tab, method);
        } else {
            return this.needFresh(res, tab, rest, call);
        }
        return true;
    }

    private lease(res: ServerResponse, tab: string, method: string): void {
        if (method === 'POST' && this.leaseFailure !== null) {
            this.refuse(res, this.leaseFailure.status, this.leaseFailure.error as ErrorWord);
            return;
        }
        if (method === 'DELETE') {
            res.writeHead(204).end();
            return;
        }
        res.writeHead(200, JSON_TYPE).end(JSON.stringify({ tab, expiresAt: 0 }));
    }

    private needFresh(res: ServerResponse, tab: string, rest: string, call: Call): boolean {
        const found = /^needs\/([^/]+)\/_\/(answer|reply)\/$/u.exec(rest);
        if (found === null) {
            return false;
        }
        const id = decodeURIComponent(found[1] ?? '');
        if (found[2] === 'answer') {
            this.answerFresh(res, tab, id);
        } else {
            this.replyFresh(res, tab, id, call);
        }
        return true;
    }

    private answerFresh(res: ServerResponse, tab: string, id: string): void {
        if (this.failed(res, 'answer')) {
            return;
        }
        setTimeout(() => {
            this.answered.push(`${tab}:${id}`);
            if (this.closeOnAnswer) {
                this.close(tab, id);
            }
            if (this.dropAfterAnswer) {
                res.socket?.destroy();
                return;
            }
            res.writeHead(200, JSON_TYPE).end(JSON.stringify({ id, tab, isOpen: false }));
        }, this.answerDelay);
    }

    private replyFresh(res: ServerResponse, tab: string, id: string, call: Call): void {
        if (this.failed(res, 'reply')) {
            return;
        }
        const body = this.bodyOf(call, res);
        if (body === null) {
            return;
        }
        const text = body['text'];
        if (typeof text !== 'string' || typeof body['pane'] !== 'string') {
            this.refuse(res, 400, 'validation');
            return;
        }
        if (text.trim() === '') {
            this.refuse(res, 400, 'empty-reply');
            return;
        }
        this.replied.push(`${tab}:${id}:${body['pane']}:${text}`);
        this.replyKeys.push(call.key);
        this.close(tab, id);
        res.writeHead(202, JSON_TYPE).end(JSON.stringify({ id, tab, isOpen: false }));
    }

    private settingsFresh(res: ServerResponse, path: string, method: string, call: Call): boolean {
        if (path !== `${API_PREFIX}settings/` || (method !== 'GET' && method !== 'PATCH')) {
            return false;
        }
        const sent: unknown = call.body === '' ? null : JSON.parse(call.body);
        if (method === 'PATCH') {
            this.settingsSent.push(sent);
        }
        const answer = this.settingsNew?.(method, sent) ?? { status: 404, body: errorJson('not-found', 'not-found') };
        res.writeHead(answer.status, JSON_TYPE).end(JSON.stringify(answer.body));
        return true;
    }

    private workFresh(res: ServerResponse, path: string, method: string, call: Call): boolean {
        const route: Route | null = this.workRoute(path);
        if (route === null || method !== 'POST') {
            return false;
        }
        if (this.failed(res, route)) {
            return true;
        }
        const body = this.bodyOf(call, res);
        if (body !== null) {
            this.work(res, route, body, call);
        }
        return true;
    }

    private workRoute(path: string): Route | null {
        const routes: Record<string, Route> = { [`${API_PREFIX}compactions/`]: 'compactRun', [`${API_PREFIX}compactions/_/preview/`]: 'compact', [`${API_PREFIX}handoffs/_/preview/`]: 'handoff' };
        return routes[path] ?? null;
    }

    private work(res: ServerResponse, route: Route, body: Record<string, unknown>, call: Call): void {
        if (route === 'compactRun') {
            this.compacted.push(Object.assign({}, body, { key: call.key }));
            res.writeHead(202, JSON_TYPE).end(JSON.stringify({ results: [], isAskingNote: false, text: 'compaction queued' }));
            return;
        }
        this.previews.push(body);
        res.writeHead(200, JSON_TYPE).end(JSON.stringify(this.previewOf(route, body)));
    }

    private previewOf(route: Route, body: Record<string, unknown>): Record<string, unknown> {
        const [tab, pane, note, to] = [fieldOf(body, 'tab'), fieldOf(body, route === 'compact' ? 'pane' : 'from'), fieldOf(body, 'note'), fieldOf(body, 'to')];
        if (route === 'compact') {
            return { tab, pane, laneKind: 'agent', text: this.compactText?.(pane, note) ?? `Guidance for ${pane}: ${note}`, limit: 3000, noteLimit: 280 };
        }
        return { tab, from: pane, to, text: `Handoff from ${pane} to ${to}`, info: null };
    }
}
