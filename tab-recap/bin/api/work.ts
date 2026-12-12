import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { parseArgs } from 'node:util';
import { textOf } from '@stateforge-labs/session-ledger';
import { messagesFor } from '#src/i18n/index.ts';
import { noteFromRequest } from '#src/recap/application/compact-start.ts';
import { HANDOFF_WAIT_MS, HANDOFF_WAIT_REFRESH_MS } from '#src/recap/application/handoff-limits.ts';
import { exitCodeOf, messageKeyOf, parseHandoffOutcome } from '#src/recap/domain/handoff-outcome.ts';
import type { HandoffOutcome } from '#src/recap/domain/handoff-outcome.ts';
import type { ApiAnswer, ApiClient, CompactionStartJson, Feature, HandoffJson, HandoffPreviewJson } from '#src/wire/api/index.ts';
import { callerLocale, callerPane, callerTab, handoffArgumentsOf, lineOfError } from '../handoff-closed.ts';
import type { HandoffArguments, HandoffValues } from '../handoff-closed.ts';
import { backendPlan, daemonLocale, settingsOver, settingsPlan, TO_LEGACY } from '../set-backend.ts';
import type { Failed, SettingsWork, ThinCtx } from '../set-backend.ts';
import { locationsOf } from './connect.ts';
import { NOT_RUNNING, RESTARTING, withFallback } from './fallback.ts';
import type { FallbackIo, GroupCall, GroupRun, PathResult } from './fallback.ts';

type Env = Readonly<Record<string, string | undefined>>;
type Deliver = Extract<HandoffArguments, { readonly mode: 'deliver' }>;
type Print = Extract<HandoffArguments, { readonly mode: 'print' }>;

type Work =
    | { readonly kind: 'compact'; readonly tab: string; readonly pane: string | null; readonly note: string | undefined; readonly delayMs: number }
    | { readonly kind: 'handoff'; readonly args: Exclude<HandoffArguments, { readonly mode: 'list' }>; readonly tab: string | null }
    | SettingsWork;

type Say = ThinCtx['say'];
export interface World {
    readonly env: Env;
    readonly now: () => number;
    readonly pause: (ms: number) => Promise<void>;
    readonly holder: () => Promise<boolean>;
}

const OK = 0;
const FAILED = 1;
const WAIT_SECONDS = 25;
const GRACE_SECONDS = 5;
const NO_TAB = 'tab-recap: 1 — the tab of the source lane is not known here: run the command in a herdr pane';
const UNKNOWN_SOURCE = new Set(['unknown-pane', 'unknown-tab']);
const RETRY_MS = 500;
const REPEAT_WITHOUT_PANE = new Set(['unknown-pane', 'not-a-lane', 'unsupported']);
const OPTIONS = { help: { type: 'boolean', short: 'h' }, note: { type: 'string' }, from: { type: 'string', multiple: true }, to: { type: 'string', multiple: true }, print: { type: 'boolean' }, refresh: { type: 'boolean' }, 'from-closed': { type: 'string', multiple: true }, tab: { type: 'string', multiple: true }, 'closed-at': { type: 'string', multiple: true }, 'list-closed': { type: 'boolean' } } as const;
const FEATURES: Readonly<Record<Work['kind'], Feature>> = { compact: 'compactions', handoff: 'handoffs', backend: 'settings', settings: 'settings' };
const LOCAL_WHEN_DOWN: ReadonlySet<Work['kind']> = new Set(['backend', 'settings']);

async function holderAlive(env: Env): Promise<boolean> {
    const [{ Pidfile }, { SYSTEM_PROCESS_TABLE }, { fsPathOf }] = await Promise.all([import('#src/adapters/os/pidfile.ts'), import('#src/adapters/os/process-table.ts'), import('#src/recap/domain/fs-path.ts')]);
    return new Pidfile(fsPathOf(locationsOf(env, homedir()).stateDir), { table: SYSTEM_PROCESS_TABLE }).alive() !== null;
}

const SYSTEM: World = { env: process.env, now: Date.now, pause: (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }), holder: () => holderAlive(process.env) };

const done = (code: number): PathResult => ({ kind: 'done', code });

function parsedOf(argv: readonly string[]): { readonly values: HandoffValues; readonly positionals: readonly string[] } | null {
    try {
        const { values, positionals } = parseArgs({ args: [...argv], allowPositionals: true, strict: true, options: OPTIONS });
        return values.help === true ? null : { values, positionals };
    } catch {
        return null;
    }
}

function compactPlan(argv: readonly string[], env: Env): Work | null {
    const parsed = parsedOf(argv);
    const tab = callerTab(env);
    const only = parsed !== null && parsed.positionals.length === 1 && Object.keys(parsed.values).every((key) => key === 'note');
    return !only || tab === null ? null : { kind: 'compact', tab, pane: callerPane(env), note: parsed.values.note, delayMs: Number(env['TAB_RECAP_COMPACT_DELAY_MS'] ?? 0) || 0 };
}

function tabOfArguments(args: Exclude<HandoffArguments, { readonly mode: 'list' }>, env: Env): string | null {
    if (args.closed !== null) {
        return String(args.closed.tab);
    }
    return callerTab(env);
}

function handoffPlan(argv: readonly string[], env: Env): Work | null {
    const parsed = parsedOf(argv);
    const args = parsed === null ? null : handoffArgumentsOf(parsed.values, parsed.positionals);
    if (args === null || 'problem' in args || args.mode === 'list') {
        return null;
    }
    return { kind: 'handoff', args, tab: tabOfArguments(args, env) };
}

export function planOf(cli: GroupCall['cli'], argv: readonly string[], env: Env): Work | null {
    if (cli === 'desktop') {
        return settingsPlan(argv);
    }
    const plans: Readonly<Record<string, () => Work | null>> = { compact: () => compactPlan(argv, env), handoff: () => handoffPlan(argv, env), backend: () => { const parsed = parsedOf(argv); return backendPlan(parsed?.positionals ?? null, Object.keys(parsed?.values ?? {}).length); } };
    return plans[argv[0] ?? '']?.() ?? null;
}

async function settled(ctx: ThinCtx, handoff: boolean, answer: Failed): Promise<PathResult> {
    if (answer.kind === 'down') {
        return answer;
    }
    if (answer.status === 404 && answer.body.error === 'not-found') {
        return TO_LEGACY;
    }
    if (answer.body.error === 'daemon-stopping') {
        return { kind: 'down', why: 'starting' };
    }
    const unknown = handoff && UNKNOWN_SOURCE.has(answer.body.error);
    const messages = messagesFor(await ctx.locale()).cli.handoff;
    ctx.say.err(`tab-recap: ${FAILED} — ${unknown ? String(messages['refused.sourceUnavailable']) : lineOfError(answer.body, await ctx.locale(), handoff)}`);
    return done(FAILED);
}

async function compactVia(ctx: ThinCtx, work: Extract<Work, { readonly kind: 'compact' }>): Promise<PathResult> {
    const note = work.note === undefined ? {} : { note: noteFromRequest(textOf(work.note)) ?? '' };
    const post = (pane: string | null): Promise<ApiAnswer<CompactionStartJson>> => ctx.client.call<CompactionStartJson>('compactions.create', {}, { body: { tab: work.tab, ...(pane === null ? {} : { pane }), ...note }, idempotencyKey: randomUUID() });
    await ctx.pause(work.delayMs);
    let answer = await post(work.pane);
    if (answer.kind === 'refused' && work.pane !== null && REPEAT_WITHOUT_PANE.has(answer.body.error)) {
        answer = await post(null);
    }
    if (answer.kind !== 'ok') {
        return ctx.failed(answer);
    }
    ctx.say.out(`tab-recap: ${answer.body.text}`);
    return done(OK);
}

async function reported(ctx: ThinCtx, outcome: HandoffOutcome, text: string | null): Promise<PathResult> {
    const key = messageKeyOf(outcome);
    const message = text ?? (key === null ? '' : String(messagesFor(await ctx.locale()).cli.handoff[key]));
    const exit = exitCodeOf(outcome);
    if (exit === OK) {
        ctx.say.out(`tab-recap: ${message}`);
    } else {
        ctx.say.err(`tab-recap: ${exit} — ${message}`);
    }
    return done(exit);
}

function outcomeOfHandoff(view: HandoffJson): HandoffOutcome {
    const parsed = parseHandoffOutcome(view.outcome, view.reason);
    return parsed.kind === 'ok' ? parsed.value : { kind: 'failed', reason: 'internal-error' };
}

const isFinal = (view: HandoffJson): boolean => view.state === 'answered' || view.state === 'interrupted';

async function follow(ctx: ThinCtx, first: HandoffJson, budgetMs: number): Promise<PathResult> {
    const stopAt = ctx.now() + budgetMs;
    let current = first;
    while (!isFinal(current)) {
        const left = stopAt - ctx.now();
        if (left <= 0) {
            return reported(ctx, { kind: 'failed', reason: 'not-answered-taken' }, null);
        }
        const wait = Math.min(WAIT_SECONDS, Math.ceil(left / 1000));
        const answer = await ctx.client.call<HandoffJson>('handoffs.get', { id: current.id }, { query: { wait: String(wait) }, timeoutMs: (wait + GRACE_SECONDS) * 1000 });
        if (answer.kind === 'down' || (answer.kind === 'refused' && answer.status === 503)) {
            await ctx.pause(RETRY_MS);
        } else if (answer.kind === 'refused') {
            ctx.say.err(`tab-recap: ${FAILED} — ${answer.body.message}`);
            return done(FAILED);
        } else {
            current = answer.body;
        }
    }
    const outcome = outcomeOfHandoff(current);
    return reported(ctx, outcome, current.text);
}

const closedOf = (closed: Deliver['closed']): object => (closed === null ? {} : { closed: { pane: String(closed.pane), closedAt: Number(closed.closedAt) } });

async function deliverVia(ctx: ThinCtx, tab: string, args: Deliver): Promise<PathResult> {
    const note = args.note === null ? {} : { note: String(args.note) };
    const body = { tab, from: String(args.from), to: String(args.to), ...note, ...(args.refresh ? { isRefreshFirst: true } : {}), ...closedOf(args.closed) };
    const made = await ctx.client.call<HandoffJson>('handoffs.create', {}, { body, idempotencyKey: randomUUID() });
    return made.kind === 'ok' ? follow(ctx, made.body, args.refresh ? HANDOFF_WAIT_REFRESH_MS : HANDOFF_WAIT_MS) : ctx.failed(made);
}

async function printVia(ctx: ThinCtx, tab: string, args: Print): Promise<PathResult> {
    const note = args.note === null ? {} : { note: args.note };
    const body = { tab, from: String(args.from), ...(args.to === null ? {} : { to: String(args.to) }), ...note, ...closedOf(args.closed) };
    const answer = await ctx.client.call<HandoffPreviewJson>('handoffs.preview', {}, { body });
    if (answer.kind !== 'ok') {
        return ctx.failed(answer);
    }
    ctx.say.out(answer.body.text);
    if (answer.body.info !== null) {
        ctx.say.err(`tab-recap: ${answer.body.info}`);
    }
    return done(OK);
}

function handoffVia(ctx: ThinCtx, work: Extract<Work, { readonly kind: 'handoff' }>): Promise<PathResult> {
    const { args, tab } = work;
    if (tab === null) {
        ctx.say.err(NO_TAB);
        return Promise.resolve(done(FAILED));
    }
    return args.mode === 'print' ? printVia(ctx, tab, args) : deliverVia(ctx, tab, args);
}


function sayOf(io: FallbackIo): Say {
    const out: unknown = Reflect.get(io, 'out');
    return { out: typeof out === 'function' ? (line) => { Reflect.apply(out, io, [line]); } : (line) => { console.log(line); }, err: io.err };
}

function viaOf(work: Work, ctx: ThinCtx): Promise<PathResult> {
    if (work.kind === 'compact') {
        return compactVia(ctx, work);
    }
    return work.kind === 'handoff' ? handoffVia(ctx, work) : settingsOver(ctx, work);
}

const refuseDown = (say: Say, starting: boolean): number => { say.err(starting ? RESTARTING : NOT_RUNNING); return FAILED; };

export async function runWork(call: GroupCall, world: World): Promise<number> {
    const work = planOf(call.cli, call.argv, world.env);
    if (work === null) {
        return call.legacy();
    }
    const say = sayOf(call.io);
    const previous = LOCAL_WHEN_DOWN.has(work.kind) ? call.legacy : async (): Promise<number> => refuseDown(say, await world.holder());
    const make = (client: ApiClient): Promise<PathResult> => {
        const ctx: ThinCtx = { client, say, now: world.now, pause: world.pause, locale: daemonLocale(client, callerLocale(world.env)), failed: (answer) => settled(ctx, work.kind === 'handoff', answer) };
        return viaOf(work, ctx);
    };
    return withFallback(call.io, FEATURES[work.kind], make, previous, { whenDown: 'local', whenOlder: LOCAL_WHEN_DOWN.has(work.kind) ? 'local' : 'say' });
}

export const run: GroupRun = (call) => runWork(call, SYSTEM);
