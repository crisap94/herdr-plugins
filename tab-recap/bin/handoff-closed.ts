import { must, textOf, type Text } from '@stateforge-labs/session-ledger';
import { noteFromRequest } from '#src/recap/application/compact-start.ts';
import type { DeliverRequest } from '#src/recap/application/handoff-request.ts';
import type { ClosedLaneIdentity } from '#src/recap/domain/closures.ts';
import { type SessionKey, type ScopeId, parsePaneId, parseTabId } from '#src/recap/domain/ids.ts';
import { instant, type Instant } from '@stateforge-labs/session-ledger';
import { messagesFor, type Locale } from '#src/i18n/index.ts';
import { messageKeyOf, parseHandoffOutcome, type HandoffOutcome } from '#src/recap/domain/handoff-outcome.ts';
import type { ApiErrorJson } from '#src/wire/api/index.ts';

export interface HandoffValues {
    readonly from?: readonly string[];
    readonly to?: readonly string[];
    readonly print?: boolean;
    readonly refresh?: boolean;
    readonly note?: string;
    readonly 'from-closed'?: readonly string[];
    readonly tab?: readonly string[];
    readonly 'closed-at'?: readonly string[];
    readonly 'list-closed'?: boolean;
}

export interface HandoffProblem {
    readonly problem: string;
}

export interface ListingArguments {
    readonly mode: 'list';
    readonly tab: ScopeId;
}

export type DeliverArguments = Omit<DeliverRequest, 'refresh'> & { readonly refresh: boolean };

export type HandoffArguments =
    | { readonly mode: 'print'; readonly from: SessionKey; readonly to: SessionKey | null; readonly note: string | null; readonly closed: ClosedLaneIdentity | null }
    | ({ readonly mode: 'deliver' } & DeliverArguments)
    | ListingArguments;

const LATEST_DATE_MS = 8_640_000_000_000_000;

export const problem = (text: string): HandoffProblem => ({ problem: text });

export function paneOf(raw: string | undefined): SessionKey | null {
    if (raw === undefined) {
        return null;
    }
    try {
        return must(parsePaneId(raw));
    } catch {
        return null;
    }
}

function closedAtOf(raw: string): Instant | null {
    if (!/^\d+$/.test(raw)) {
        return null;
    }
    const ms = Number(raw);
    return Number.isSafeInteger(ms) && ms <= LATEST_DATE_MS ? instant(ms) : null;
}

const CLOSED_OPTIONS = ['from-closed', 'tab', 'closed-at'] as const;

const hasAnyClosedOption = (values: HandoffValues): boolean => CLOSED_OPTIONS.some((key) => values[key] !== undefined);

const hasEveryClosedOption = (values: HandoffValues): boolean => CLOSED_OPTIONS.every((key) => values[key] !== undefined);

const repeatsClosedOption = (values: HandoffValues): boolean => CLOSED_OPTIONS.some((key) => (values[key] ?? []).length > 1);

function identityOf(rawPane: string | undefined, rawTab: string | undefined, rawAt: string | undefined): ClosedLaneIdentity | HandoffProblem {
    const pane = paneOf(rawPane);
    if (rawTab === undefined || pane === null) {
        return problem('--from-closed needs a pane id and --tab a tab id');
    }
    const closedAt = rawAt === undefined ? null : closedAtOf(rawAt);
    return closedAt === null ? problem('--closed-at needs a non-negative integer') : { tab: must(parseTabId(rawTab)), pane, closedAt };
}

export function closedOf(values: HandoffValues): ClosedLaneIdentity | HandoffProblem | null {
    if (!hasAnyClosedOption(values)) {
        return null;
    }
    if (!hasEveryClosedOption(values)) {
        return problem('--from-closed, --tab and --closed-at go together');
    }
    if (repeatsClosedOption(values)) {
        return problem('a closed-source option is given more than once');
    }
    const [rawPane] = values['from-closed'] ?? [];
    const [rawTab] = values.tab ?? [];
    const [rawAt] = values['closed-at'] ?? [];
    return identityOf(rawPane, rawTab, rawAt);
}

export function sourceProblem(froms: readonly string[], closed: ClosedLaneIdentity | null): string | null {
    if (closed === null && froms.length === 0) {
        return '--from is required';
    }
    if (froms.length > 1) {
        return '--from given more than once';
    }
    return closed !== null && froms.length > 0 ? '--from and --from-closed are exclusive' : null;
}

export function targetProblem(values: HandoffValues, closed: ClosedLaneIdentity | null): string | null {
    if ((values.to ?? []).length > 1) {
        return '--to given more than once';
    }
    if (closed !== null && values.refresh === true) {
        return '--from-closed does not go with --refresh';
    }
    return values.print === true && values.refresh === true ? '--refresh does not go with --print' : null;
}

export function listingOf(values: HandoffValues, positionals: readonly string[]): ListingArguments | HandoffProblem {
    if (positionals.length > 1) {
        return problem('handoff takes no argument');
    }
    const tabs = values.tab ?? [];
    const [tab] = tabs;
    if (tabs.length !== 1 || tab === undefined) {
        return problem(tabs.length === 0 ? '--list-closed needs --tab' : '--tab given more than once');
    }
    const clashes = [values.from, values['from-closed'], values.to, values.print, values.note, values.refresh, values['closed-at']].some((value) => value !== undefined);
    return clashes ? problem('--list-closed takes only --tab') : { mode: 'list', tab: must(parseTabId(tab)) };
}

function shapeProblem(values: HandoffValues, positionals: readonly string[], closed: ClosedLaneIdentity | null): string | null {
    if (positionals.length > 1) {
        return 'handoff takes no argument';
    }
    return sourceProblem(values.from ?? [], closed) ?? targetProblem(values, closed);
}

function printOf(values: HandoffValues, from: SessionKey, note: string | null, closed: ClosedLaneIdentity | null): HandoffArguments | HandoffProblem {
    const raw = values.to?.[0];
    if (raw === undefined) {
        return { mode: 'print', from, to: null, note, closed };
    }
    const to = paneOf(raw);
    return to === null ? problem('--to needs a pane id') : { mode: 'print', from, to, note, closed };
}

function deliverOf(values: HandoffValues, from: SessionKey, note: Text | null, closed: ClosedLaneIdentity | null): HandoffArguments | HandoffProblem {
    const raw = values.to?.[0];
    if (raw === undefined) {
        return problem('--to is required unless --print');
    }
    const to = paneOf(raw);
    return to === null ? problem('--to needs a pane id') : { mode: 'deliver', from, to, note, refresh: values.refresh === true, closed };
}

export function handoffArgumentsOf(values: HandoffValues, positionals: readonly string[]): HandoffArguments | HandoffProblem {
    if (values['list-closed'] === true) {
        return listingOf(values, positionals);
    }
    const selector = closedOf(values);
    if (selector !== null && 'problem' in selector) {
        return selector;
    }
    const shape = shapeProblem(values, positionals, selector);
    if (shape !== null) {
        return problem(shape);
    }
    const from = selector === null ? paneOf(values.from?.[0]) : selector.pane;
    if (from === null) {
        return problem('--from needs a pane id');
    }
    const note = values.note === undefined ? null : noteFromRequest(textOf(values.note));
    return values.print === true ? printOf(values, from, note, selector) : deliverOf(values, from, note, selector);
}

type CallerEnv = Readonly<Record<string, string | undefined>>;

function fromContext(env: CallerEnv, names: readonly string[]): string | null {
    let context: unknown = null;
    try {
        context = JSON.parse(env['HERDR_PLUGIN_CONTEXT_JSON'] ?? '{}');
    } catch { }
    for (const name of names) {
        const found: unknown = typeof context === 'object' && context !== null ? Reflect.get(context, name) : undefined;
        if (typeof found === 'string' && found !== '') {
            return found;
        }
    }
    return null;
}

export const callerTab = (env: CallerEnv): string | null => fromContext(env, ['tab_id', 'focused_tab_id']) ?? env['HERDR_TAB_ID'] ?? null;

export const callerPane = (env: CallerEnv): string | null => fromContext(env, ['pane_id', 'focused_pane_id']) ?? env['HERDR_PANE_ID'] ?? null;

export function callerLocale(env: CallerEnv): 'en' | 'es' {
    const raw = env['TAB_RECAP_LOCALE'] ?? env['LC_ALL'] ?? env['LANG'] ?? '';
    return raw.toLowerCase().startsWith('es') ? 'es' : 'en';
}

const KINDS = ['refused', 'failed', 'unsupported'] as const;

function candidatesOf(body: ApiErrorJson): readonly (readonly [string, string | null])[] {
    const detail = typeof body.detail === 'string' ? body.detail : null;
    const byError: Readonly<Partial<Record<ApiErrorJson['error'], readonly (readonly [string, string | null])[]>>> = {
        'handoff-refused': KINDS.map((kind) => [kind, detail] as const),
        'source-unavailable': [['refused', 'source-unavailable']],
        unsupported: [['unsupported', 'no-plan']],
    };
    return byError[body.error] ?? [];
}

function outcomeOfBody(body: ApiErrorJson): HandoffOutcome | null {
    for (const [kind, reason] of candidatesOf(body)) {
        const parsed = parseHandoffOutcome(kind, reason);
        if (parsed.kind === 'ok') {
            return parsed.value;
        }
    }
    return null;
}

export function lineOfError(body: ApiErrorJson, locale: Locale, handoff: boolean): string {
    const outcome = handoff ? outcomeOfBody(body) : null;
    const key = outcome === null ? null : messageKeyOf(outcome);
    if (key !== null) {
        return String(messagesFor(locale).cli.handoff[key]);
    }
    const detail = typeof body.detail === 'object' ? Object.entries(body.detail).map(([field, problems]) => `${field} ${problems.join(', ')}`).join('; ') : (body.detail ?? '');
    return detail === '' ? body.message : `${body.message}: ${detail}`;
}
