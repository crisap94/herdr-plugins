import { DESKTOP_WORDS, TERMINAL_WORDS } from '#src/wire/api/index.ts';
import type { WordGroup, WordRoute } from '#src/wire/api/index.ts';
import type { CliName, ExitCode, FallbackIo, GroupRun } from './api/fallback.ts';

export type Slotted = (word: string, args: readonly string[]) => Promise<(() => Promise<ExitCode>) | undefined>;
export type WordTables = Readonly<Record<CliName, Readonly<Record<string, WordRoute>>>>;

export interface EntryIo extends FallbackIo {
    readonly out: (line: string) => void;
    readonly legacy: (argv: readonly string[]) => Promise<ExitCode>;
    readonly slotted?: Slotted;
}

const FAILED = 1;
const GROUPS: Readonly<Record<Exclude<WordGroup, 'local'>, () => Promise<{ readonly run: GroupRun }>>> = {
    tabs: () => import('./api/tabs.ts'),
    lifecycle: () => import('./api/lifecycle.ts'),
    work: () => import('./api/work.ts'),
};
const TABLES: WordTables = { terminal: TERMINAL_WORDS, desktop: DESKTOP_WORDS };

const defaultSlotted: Slotted = async (word, args) => (await import('./command-table.ts')).slottedCommand(word, args);

async function attempt(io: EntryIo, command: () => Promise<ExitCode>): Promise<ExitCode> {
    try {
        return await command();
    } catch (error) {
        io.err(`tab-recap: 1 — ${error instanceof Error ? error.message : String(error)}`);
        return FAILED;
    }
}

async function runLocal(io: EntryIo, word: string, argv: readonly string[]): Promise<ExitCode> {
    const command = await (io.slotted ?? defaultSlotted)(word, argv.slice(1));
    return command === undefined ? io.legacy(argv) : attempt(io, command);
}

function routeOf(table: Readonly<Record<string, WordRoute>>, word: string | undefined): WordRoute | null {
    return word !== undefined && Object.hasOwn(table, word) ? (table[word] ?? null) : null;
}

export async function runEntry(cli: CliName, argv: readonly string[], io: EntryIo, tables: WordTables = TABLES): Promise<ExitCode> {
    const [word = ''] = argv;
    const route = routeOf(tables[cli], word);
    const legacy = (): Promise<ExitCode> => io.legacy(argv);
    if (route === null || route.kind === 'legacy') {
        return legacy();
    }
    if (route.kind === 'local') {
        return runLocal(io, word, argv);
    }
    if (route.group === 'local') {
        return legacy();
    }
    const { run } = await GROUPS[route.group]();
    return attempt(io, () => run({ cli, word, argv, io, legacy }));
}
