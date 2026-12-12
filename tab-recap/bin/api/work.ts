import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { textOf } from '@stateforge-labs/session-ledger';
import { messagesFor } from '#src/i18n/index.ts';
import type { Locale } from '#src/i18n/index.ts';
import { noteFromRequest } from '#src/recap/application/compact-start.ts';
import { HANDOFF_WAIT_MS, HANDOFF_WAIT_REFRESH_MS } from '#src/recap/application/handoff-limits.ts';
import { exitCodeOf, messageKeyOf, parseHandoffOutcome } from '#src/recap/domain/handoff-outcome.ts';
import type { HandoffOutcome } from '#src/recap/domain/handoff-outcome.ts';
import type { ApiClient, ApiErrorJson, ClosedLaneJson, CompactionStartJson, Feature, HandoffJson, HandoffPreviewJson, ListOf } from '#src/wire/api/index.ts';
import { handoffArgumentsOf } from '../handoff-closed.ts';
import type { HandoffArguments, HandoffValues } from '../handoff-closed.ts';
import { backendPlan, settingsOver, settingsPlan } from '../set-backend.ts';
import type { Failed, SettingsWork, ThinCtx } from '../set-backend.ts';
import { withFallback } from './fallback.ts';
import type { FallbackIo, GroupCall, GroupRun, PathResult, WhenDown } from './fallback.ts';

type Env = Readonly<Record<string, string | undefined>>;
type Deliver = Extract<HandoffArguments, { readonly mode: 'deliver' }>;
type Print = Extract<HandoffArguments, { readonly mode: 'print' }>;

type Work =
    | { readonly kind: 'compact'; readonly tab: string; readonly pane: string | null; readonly note: string | undefined }
    | { readonly kind: 'handoff'; readonly args: HandoffArguments; readonly tab: string }
    | SettingsWork;

type Say = ThinCtx['say'];
export interface World {
    readonly env: Env;
    readonly now: () => number;
}

const OK = 0;
const FAILED = 1;
const WAIT_SECONDS = 25;
const GRACE_SECONDS = 5;
const OPTIONS = { help: { type: 'boolean', short: 'h' }, note: { type: 'string' }, from: { type: 'string', multiple: true }, to: { type: 'string', multiple: true }, print: { type: 'boolean' }, refresh: { type: 'boolean' }, 'from-closed': { type: 'string', multiple: true }, tab: { type: 'string', multiple: true }, 'closed-at': { type: 'string', multiple: true }, 'list-closed': { type: 'boolean' } } as const;
const FEATURES: Readonly<Record<Work['kind'], Feature>> = { compact: 'compactions', handoff: 'handoffs', backend: 'settings', settings: 'settings' };
const LOCAL_WHEN_DOWN: ReadonlySet<Work['kind']> = new Set(['backend', 'settings']);
const SYSTEM: World = { env: process.env, now: Date.now };

const done = (code: number): PathResult => ({ kind: 'done', code });

function contextOf(env: Env): object | null {
    try {
        const parsed: unknown = JSON.parse(env['HERDR_PLUGIN_CONTEXT_JSON'] ?? '{}');
        return typeof parsed === 'object' && parsed !== null ? parsed : null;
    } catch {
        return null;
    }
}

function fromContext(env: Env, names: readonly string[]): string | null {
    const context = contextOf(env);
    for (const name of names) {
        const found: unknown = context === null ? undefined : Reflect.get(context, name);
        if (typeof found === 'string' && found !== '') {
            return found;
        }
    }
    return null;
}

const tabOf = (env: Env): string | null => fromContext(env, ['tab_id', 'focused_tab_id']) ?? env['HERDR_TAB_ID'] ?? null;
const paneOf = (env: Env): string | null => fromContext(env, ['pane_id', 'focused_pane_id']) ?? env['HERDR_PANE_ID'] ?? null;

function localeOf(env: Env): Locale {
    const raw = env['TAB_RECAP_LOCALE'] ?? env['LC_ALL'] ?? env['LANG'] ?? '';
    return raw.toLowerCase().startsWith('es') ? 'es' : 'en';
}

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
    const tab = tabOf(env);
    const only = parsed !== null && parsed.positionals.length === 1 && Object.keys(parsed.values).every((key) => key === 'note');
    return !only || tab === null ? null : { kind: 'compact', tab, pane: paneOf(env), note: parsed.values.note };
}

function tabOfArguments(args: HandoffArguments, env: Env): string | null {
    if (args.mode === 'list') {
        return String(args.tab);
    }
    return args.closed === null ? tabOf(env) : String(args.closed.tab);
}

function handoffPlan(argv: readonly string[], env: Env): Work | null {
    const parsed = parsedOf(argv);
    const args = parsed === null ? null : handoffArgumentsOf(parsed.values, parsed.positionals);
    if (args === null || 'problem' in args) {
        return null;
    }
    const tab = tabOfArguments(args, env);
    return tab === null ? null : { kind: 'handoff', args, tab };
}

export function planOf(cli: GroupCall['cli'], argv: readonly string[], env: Env): Work | null {
    if (cli === 'desktop') {
        return settingsPlan(argv);
    }
    const plans: Readonly<Record<string, () => Work | null>> = { compact: () => compactPlan(argv, env), handoff: () => handoffPlan(argv, env), backend: () => { const parsed = parsedOf(argv); return backendPlan(parsed?.positionals ?? null, Object.keys(parsed?.values ?? {}).length); } };
    return plans[argv[0] ?? '']?.() ?? null;
}

function outcomeOfBody(body: ApiErrorJson): HandoffOutcome | null {
    const detail = typeof body.detail === 'string' ? body.detail : null;
    const pairs: Readonly<Partial<Record<ApiErrorJson['error'], readonly [string, string | null]>>> = { 'handoff-refused': ['refused', detail], 'source-unavailable': ['refused', 'source-unavailable'], unsupported: ['unsupported', 'no-plan'] };
    const pair = pairs[body.error];
    const parsed = pair === undefined ? null : parseHandoffOutcome(pair[0], pair[1]);
    return parsed !== null && parsed.kind === 'ok' ? parsed.value : null;
}

function lineOfError(body: ApiErrorJson, locale: Locale): string {
    const outcome = outcomeOfBody(body);
    const key = outcome === null ? null : messageKeyOf(outcome);
    if (key !== null) {
        return String(messagesFor(locale).cli.handoff[key]);
    }
    const detail = typeof body.detail === 'object' ? Object.entries(body.detail).map(([field, problems]) => `${field} ${problems.join(', ')}`).join('; ') : (body.detail ?? '');
    return detail === '' ? body.message : `${body.message}: ${detail}`;
}

function settled(say: Say, locale: Locale, answer: Failed): PathResult {
    if (answer.kind === 'down') {
        return answer;
    }
    if (answer.status === 404 && answer.body.error === 'not-found') {
        return { kind: 'refused', probe: { status: answer.status, error: answer.body.error } };
    }
    if (answer.body.error === 'daemon-stopping') {
        return { kind: 'down', why: 'starting' };
    }
    say.err(`tab-recap: ${FAILED} — ${lineOfError(answer.body, locale)}`);
    return done(FAILED);
}

async function compactVia(ctx: ThinCtx, work: Extract<Work, { readonly kind: 'compact' }>): Promise<PathResult> {
    const note = work.note === undefined ? {} : { note: noteFromRequest(textOf(work.note)) ?? '' };
    const body = { tab: work.tab, ...(work.pane === null ? {} : { pane: work.pane }), ...note };
    const answer = await ctx.client.call<CompactionStartJson>('compactions.create', {}, { body, idempotencyKey: randomUUID() });
    if (answer.kind !== 'ok') {
        return ctx.failed(answer);
    }
    ctx.say.out(`tab-recap: ${answer.body.text}`);
    return done(OK);
}

function reported(ctx: ThinCtx, outcome: HandoffOutcome, text: string | null): PathResult {
    const key = messageKeyOf(outcome);
    const message = text ?? (key === null ? '' : String(messagesFor(ctx.locale).cli.handoff[key]));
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
        if (answer.kind !== 'ok') {
            return ctx.failed(answer);
        }
        current = answer.body;
    }
    return reported(ctx, outcomeOfHandoff(current), current.text);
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

async function listVia(ctx: ThinCtx, tab: string): Promise<PathResult> {
    const answer = await ctx.client.call<ListOf<ClosedLaneJson>>('handoffs.closedLanes', { tab });
    if (answer.kind !== 'ok') {
        return ctx.failed(answer);
    }
    const text = answer.body.results.map((lane) => [lane.pane, '', String(lane.closedAt), ''].join('\t')).join('\n');
    if (text !== '') {
        ctx.say.out(text);
    }
    return done(OK);
}

function handoffVia(ctx: ThinCtx, work: Extract<Work, { readonly kind: 'handoff' }>): Promise<PathResult> {
    const { args, tab } = work;
    if (args.mode === 'list') {
        return listVia(ctx, tab);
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

export async function runWork(call: GroupCall, world: World): Promise<number> {
    const work = planOf(call.cli, call.argv, world.env);
    if (work === null) {
        return call.legacy();
    }
    const whenDown: WhenDown = LOCAL_WHEN_DOWN.has(work.kind) ? 'local' : 'say';
    const say = sayOf(call.io);
    const locale = localeOf(world.env);
    const make = (client: ApiClient): Promise<PathResult> => viaOf(work, { client, say, now: world.now, locale, failed: (answer) => settled(say, locale, answer) });
    return withFallback(call.io, FEATURES[work.kind], make, call.legacy, whenDown);
}

export const run: GroupRun = (call) => runWork(call, SYSTEM);
