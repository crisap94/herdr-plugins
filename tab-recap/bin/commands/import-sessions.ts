import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { instant, must, parseDirectory, textOf, type Text } from '@stateforge-labs/session-ledger';
import { importSessions, type Imported, type ImportReport, type ImportRequest } from '#src/adapters/db/merge/session-import.ts';
import type { HomeRewrite, TabNotes } from '#src/adapters/db/merge/session-extract.ts';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { parseSessionId, type SessionId } from '#src/recap/domain/ids.ts';
import { claimImport, releaseImport } from '#src/adapters/os/import-lock.ts';
import { ownerOf, pauseDaemon, resumeDaemon, type PauseDeps } from './import-pause.ts';

const OK = 0;
const FAILED = 1;
const USAGE = 2;

export const IMPORT_USAGE = 'usage: tab-recap import-sessions <store> --sessions <id,id,...|@file> [--rewrite-home FROM=TO] [--tab-notes skip|origin] [--dry-run]';

export interface ImportOptions {
    readonly store: string;
    readonly sessions: readonly SessionId[];
    readonly rewrite: HomeRewrite | null;
    readonly tabNotes: TabNotes;
    readonly dryRun: boolean;
}

export interface ImportCommandDeps extends PauseDeps {
    readonly root: string;
    readonly out: (line: string) => void;
    readonly err: (line: string) => void;
    readonly now: () => number;
}

const TAB_NOTES: readonly TabNotes[] = ['skip', 'origin'];

type Parsed<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly why: string };

const good = <T>(value: T): Parsed<T> => ({ ok: true, value });

const bad = <T>(why: string): Parsed<T> => ({ ok: false, why });

function idsTextOf(value: string): Parsed<string> {
    if (!value.startsWith('@')) {
        return good(value);
    }
    try {
        return good(readFileSync(value.slice(1), 'utf8'));
    } catch {
        return bad(`cannot read the session ids in ${value.slice(1)}`);
    }
}

function sessionsOf(value: string | undefined): Parsed<readonly SessionId[]> {
    if (value === undefined) {
        return bad('--sessions is required');
    }
    const text = idsTextOf(value);
    if (!text.ok) {
        return bad(text.why);
    }
    const words = text.value.split(/[\s,]+/).filter((word) => word !== '');
    const parsed = words.map((word) => parseSessionId(word));
    const wrong = words.find((_, at) => parsed[at]?.kind !== 'ok');
    if (wrong !== undefined) {
        return bad(`not a session id: ${wrong}`);
    }
    return words.length === 0 ? bad('no session ids given') : good(parsed.flatMap((one) => (one.kind === 'ok' ? [one.value] : [])));
}

const homeOf = (path: string | undefined): string | null => {
    const trimmed = path?.replace(/\/+$/u, '') ?? '';
    return trimmed.startsWith('/') && !trimmed.includes('//') ? trimmed : null;
};

function rewriteOf(value: string | undefined): Parsed<HomeRewrite | null> {
    if (value === undefined) {
        return good(null);
    }
    const [from, to, ...rest] = value.split('=');
    const fromHome = homeOf(from);
    const toHome = homeOf(to);
    return fromHome === null || toHome === null || rest.length > 0 ? bad(`--rewrite-home wants FROM=TO, two absolute paths, not ${value}`) : good({ from: textOf(fromHome), to: textOf(toHome) });
}

const tabNotesOf = (value: unknown): Parsed<TabNotes> => {
    const found = TAB_NOTES.find((one) => one === value);
    return found === undefined ? bad('--tab-notes is skip or origin') : good(found);
};

const storeOf = (positionals: readonly string[]): Parsed<string> => {
    const [store] = positionals;
    return positionals.length === 1 && store !== undefined ? good(store) : bad('give exactly one source store');
};

const IMPORT_OPTIONS = { sessions: { type: 'string' }, 'rewrite-home': { type: 'string' }, 'tab-notes': { type: 'string', default: 'skip' }, 'dry-run': { type: 'boolean', default: false } } as const;

function argumentsOf(argv: readonly string[]): ReturnType<typeof parseArgs<{ args: string[]; allowPositionals: true; strict: true; options: typeof IMPORT_OPTIONS }>> | string {
    try {
        return parseArgs({ args: [...argv], allowPositionals: true, strict: true, options: IMPORT_OPTIONS });
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

export function parseImportArguments(argv: readonly string[]): ImportOptions | string {
    const parsed = argumentsOf(argv);
    if (typeof parsed === 'string') {
        return parsed;
    }
    const { values, positionals } = parsed;
    const store = storeOf(positionals);
    const sessions = sessionsOf(values.sessions);
    const rewrite = rewriteOf(values['rewrite-home']);
    const tabNotes = tabNotesOf(values['tab-notes']);
    if (!store.ok) return store.why;
    if (!sessions.ok) return sessions.why;
    if (!rewrite.ok) return rewrite.why;
    if (!tabNotes.ok) return tabNotes.why;
    return { store: store.value, sessions: sessions.value, rewrite: rewrite.value, tabNotes: tabNotes.value, dryRun: values['dry-run'] };
}

const listed = (label: string, values: readonly string[]): string => `${label}: ${values.length === 0 ? 'none' : values.join(' ')}`;

export function reportLines(report: ImportReport, tabNotes: TabNotes): readonly string[] {
    const { selection } = report;
    return [
        listed('scoped sessions copied', selection.scoped),
        listed('left alone, notes already here', selection.present),
        listed(tabNotes === 'origin' ? 'tab-filed sessions, adopted on their first attach' : 'tab-filed sessions skipped (--tab-notes skip)', selection.tabFiled),
        listed('laptop tabs copied for adoption', selection.originTabs),
        listed('not in the source store', selection.missing),
        `rows: ${[...report.rows].map(([table, n]) => `${table} ${n}`).join(', ') || 'none'}`,
    ];
}

function told(outcome: Imported, options: ImportOptions, deps: ImportCommandDeps): number {
    if (outcome.kind === 'failed') {
        deps.err(`tab-recap: 1 — import failed: ${outcome.why}`);
        return FAILED;
    }
    deps.out(`tab-recap: ${outcome.kind === 'planned' ? 'dry run, nothing written' : `imported; the store before the import is at ${outcome.backup}`}`);
    for (const line of reportLines(outcome.report, options.tabNotes)) {
        deps.out(`  ${line}`);
    }
    return OK;
}

async function pausedImport(request: Omit<ImportRequest, 'write'>, options: ImportOptions, deps: ImportCommandDeps): Promise<number> {
    const paused = await pauseDaemon(deps.root, deps);
    if (paused.kind === 'still-running') {
        deps.err(`tab-recap: 1 — the daemon ${paused.pid} did not stop; nothing was imported`);
        return FAILED;
    }
    if (paused.kind === 'busy') {
        deps.err(`tab-recap: 1 — the daemon lock is held${paused.pid === null ? '' : ` by ${paused.pid}`}; nothing was imported`);
        return FAILED;
    }
    let code = FAILED;
    try {
        code = told(importSessions({ ...request, write: 'write' }), options, deps);
    } finally {
        const failed = await resumeDaemon(deps.root, paused.paused, deps);
        for (const host of failed) {
            deps.err(`tab-recap: 1 — the daemon did not start again for the ${host} host; start it by hand (the store before the import is under import/)`);
        }
        code = failed.length > 0 ? FAILED : code;
    }
    return code;
}

export async function importSessionsCommand(argv: readonly string[], deps: ImportCommandDeps): Promise<number> {
    const options = parseImportArguments(argv);
    if (typeof options === 'string') {
        deps.err(`tab-recap: 2 — ${options}\n${IMPORT_USAGE}`);
        return USAGE;
    }
    const request = { root: must(parseDirectory(deps.root)), source: fsPathOf(options.store), sessions: options.sessions, rewrite: options.rewrite, tabNotes: options.tabNotes, now: instant(deps.now()), log: (line: Text): void => { deps.out(`  ${line}`); } };
    if (options.dryRun) {
        return told(importSessions({ ...request, write: 'dry-run' }), options, deps);
    }
    const claim = claimImport(fsPathOf(deps.root), ownerOf(deps));
    if (claim.kind === 'held') {
        deps.err(`tab-recap: 1 — another import${claim.holder === null ? '' : ` (${claim.holder.pid})`} is running; nothing was imported`);
        return FAILED;
    }
    try {
        return await pausedImport(request, options, deps);
    } finally {
        releaseImport(fsPathOf(deps.root), ownerOf(deps));
    }
}
