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
    readonly locale: Locale;
    readonly failed: (answer: Failed) => PathResult;
}

export type SettingsWork =
    | { readonly kind: 'backend'; readonly choice: string; readonly model: string | undefined }
    | { readonly kind: 'settings'; readonly sets: Readonly<Record<string, string>> | null };

type Shown = SettingsJson & Partial<SettingsSavedJson>;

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

async function backendVia(ctx: ThinCtx, work: Extract<SettingsWork, { readonly kind: 'backend' }>): Promise<PathResult> {
    const body = { harness: work.choice, ...(work.model === undefined ? {} : { [`model.${work.choice}`]: work.model }) };
    const answer = await ctx.client.call<SettingsSavedJson>('settings.update', {}, { body });
    if (answer.kind !== 'ok') {
        return ctx.failed(answer);
    }
    const refused = answer.body.rejected;
    if (refused.length > 0) {
        ctx.say.err(`tab-recap: ${FAILED} — ${refused.map((each) => `${each.id} ${each.why}`).join(', ')}`);
        return { kind: 'done', code: FAILED };
    }
    const model = answer.body.results.find((each) => each.id === `model.${work.choice}`)?.value ?? '';
    const named = work.choice === 'auto' || model === '' ? work.choice : `${work.choice}/${model}`;
    ctx.say.out(`tab-recap: ${messagesFor(answer.body.effectiveLocale === 'es' ? 'es' : 'en').cli.backendNow(textOf(named))}`);
    return { kind: 'done', code: OK };
}

async function settingsVia(ctx: ThinCtx, work: Extract<SettingsWork, { readonly kind: 'settings' }>): Promise<PathResult> {
    const answer = work.sets === null ? await ctx.client.call<Shown>('settings.get', {}) : await ctx.client.call<Shown>('settings.update', {}, { body: work.sets });
    if (answer.kind !== 'ok') {
        return ctx.failed(answer);
    }
    ctx.say.out(JSON.stringify(answer.body));
    return { kind: 'done', code: (answer.body.rejected?.length ?? 0) > 0 ? FAILED : OK };
}

export function settingsOver(ctx: ThinCtx, work: SettingsWork): Promise<PathResult> {
    return work.kind === 'backend' ? backendVia(ctx, work) : settingsVia(ctx, work);
}
