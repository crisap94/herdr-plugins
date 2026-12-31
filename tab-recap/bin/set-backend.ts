import { BACKEND_IDS, hasModel, textOf } from '@stateforge-labs/session-ledger';
import { messagesFor } from '#src/i18n/index.ts';
import type { Locale } from '#src/i18n/index.ts';
import type { ApiAnswer, ApiClient, SettingsJson, SettingsSavedJson } from '#src/wire/api/index.ts';
import type { PathResult } from './api/fallback.ts';

export { setValues } from '#src/adapters/os/config/file.ts';

export type Failed = Exclude<ApiAnswer<never>, { readonly kind: 'ok' }>;

export interface ThinCtx {
    readonly client: ApiClient;
    readonly say: { readonly out: (line: string) => void; readonly err: (line: string) => void };
    readonly now: () => number;
    readonly pause: (ms: number) => Promise<void>;
    readonly locale: () => Promise<Locale>;
    readonly failed: (answer: Failed) => Promise<PathResult> | PathResult;
}

export type SettingsWork =
    | { readonly kind: 'backend'; readonly choice: string; readonly model: string | undefined }
    | { readonly kind: 'settings'; readonly sets: Readonly<Record<string, string>> | null };

type Shown = SettingsJson & Partial<SettingsSavedJson>;

const localeOfDaemon = (value: string): Locale => (value === 'es' ? 'es' : 'en');

export function daemonLocale(client: ApiClient, fallback: Locale): () => Promise<Locale> {
    let found: Promise<Locale> | null = null;
    return () => {
        found ??= client.call<SettingsJson>('settings.get', {}).then((answer) => (answer.kind === 'ok' ? localeOfDaemon(answer.body.effectiveLocale) : fallback));
        return found;
    };
}

export const TO_LEGACY: PathResult = { kind: 'refused', probe: { status: 404, error: 'not-found' } };

const OK = 0;
const FAILED = 1;

function assignmentsOf(words: readonly string[]): Readonly<Record<string, string>> | null {
    const at = words.map((word) => word.indexOf('='));
    return words.length === 0 || at.some((index) => index <= 0) ? null : Object.fromEntries(words.map((word, index) => [word.slice(0, at[index]), word.slice((at[index] ?? 0) + 1)]));
}

export function settingsPlan(argv: readonly string[]): SettingsWork | null {
    const rest = argv.slice(1);
    const sets = rest[0] === 'set' ? assignmentsOf(rest.slice(1)) : null;
    if (argv[0] !== 'settings') {
        return null;
    }
    if (rest.length === 0) {
        return { kind: 'settings', sets: null };
    }
    return sets === null ? null : { kind: 'settings', sets };
}

export function backendPlan(positionals: readonly string[] | null, optionCount: number): SettingsWork | null {
    const [, arg, model] = positionals ?? [];
    const choice = arg === 'auto' ? 'auto' : BACKEND_IDS.find((id) => id === arg);
    const modelFits = model === undefined || (choice !== undefined && choice !== 'auto' && hasModel(choice));
    return positionals === null || optionCount > 0 || choice === undefined || !modelFits ? null : { kind: 'backend', choice, model };
}

async function modelListed(ctx: ThinCtx, choice: string, model: string): Promise<PathResult | null> {
    const listed = await ctx.client.call<SettingsJson>('settings.get', {});
    if (listed.kind !== 'ok') {
        return ctx.failed(listed);
    }
    const target = listed.body.results.find((each) => each.id === `model.${choice}`);
    return target !== undefined && (target.isOtherAllowed === true || target.options.includes(model)) ? null : TO_LEGACY;
}

async function backendVia(ctx: ThinCtx, work: Extract<SettingsWork, { readonly kind: 'backend' }>): Promise<PathResult> {
    const refused = work.model === undefined ? null : await modelListed(ctx, work.choice, work.model);
    if (refused !== null) {
        return refused;
    }
    const body = { harness: work.choice, ...(work.model === undefined ? {} : { [`model.${work.choice}`]: work.model }) };
    const answer = await ctx.client.call<SettingsSavedJson>('settings.update', {}, { body });
    if (answer.kind !== 'ok') {
        return ctx.failed(answer);
    }
    return backendReport(ctx, work.choice, answer.body);
}

function backendReport(ctx: ThinCtx, choice: string, saved: SettingsSavedJson): PathResult {
    if (saved.rejected.length > 0) {
        ctx.say.err(`tab-recap: ${FAILED} — ${saved.rejected.map((each) => `${each.id} ${each.why}`).join(', ')}`);
        return { kind: 'done', code: FAILED };
    }
    const model = saved.results.find((each) => each.id === `model.${choice}`)?.value ?? '';
    const named = choice === 'auto' || model === '' ? choice : `${choice}/${model}`;
    ctx.say.out(`tab-recap: ${messagesFor(saved.effectiveLocale === 'es' ? 'es' : 'en').cli.backendNow(textOf(named))}`);
    return { kind: 'done', code: OK };
}

function previousDocument(body: Shown): string {
    const envOf = (id: string): string => body.results.find((each) => each.id === id)?.env ?? id;
    const settings = body.results.map((each) => ({ id: each.id, env: each.env, kind: each.kind, value: each.value, options: each.options, locked: each.isLocked, ...(each.labels === undefined || Object.keys(each.labels).length === 0 ? {} : { labels: each.labels }), ...(each.isOtherAllowed === true ? { other: true } : {}) }));
    const outcome = body.saved === undefined || body.rejected === undefined ? {} : { saved: body.saved.map(envOf), rejected: body.rejected };
    return JSON.stringify({ locale: { setting: body.results.find((each) => each.id === 'locale')?.value ?? 'auto', effective: body.effectiveLocale }, settings, ...outcome });
}

async function settingsVia(ctx: ThinCtx, work: Extract<SettingsWork, { readonly kind: 'settings' }>): Promise<PathResult> {
    const answer = work.sets === null ? await ctx.client.call<Shown>('settings.get', {}) : await ctx.client.call<Shown>('settings.update', {}, { body: work.sets });
    if (answer.kind !== 'ok') {
        return ctx.failed(answer);
    }
    ctx.say.out(previousDocument(answer.body));
    return { kind: 'done', code: (answer.body.rejected?.length ?? 0) > 0 ? FAILED : OK };
}

export function settingsOver(ctx: ThinCtx, work: SettingsWork): Promise<PathResult> {
    return work.kind === 'backend' ? backendVia(ctx, work) : settingsVia(ctx, work);
}
