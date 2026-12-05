import type { LaunchKind } from '#src/host/install.mjs';

export const LAUNCH_WORD = 'launch';
export const USAGE_CODE = 2;

type Entry = () => Promise<unknown>;

export interface Entries {
    readonly kinds: Readonly<Record<LaunchKind, Entry>>;
    readonly command: Entry;
    readonly err: (line: string) => void;
}

export const ENTRIES: Entries = {
    kinds: {
        daemon: () => import('#src/daemon/main.ts'),
        column: () => import('#src/pane/relay-main.ts'),
        setup: () => import('#src/setup/main.ts'),
        compact: () => import('#src/compact/main.ts'),
    },
    command: () => import('./tab-recap.ts'),
    err: (line) => { console.error(line); },
};

export const usageLine = (kinds: readonly string[]): string => `tab-recap: ${USAGE_CODE} — USAGE: tab-recap ${LAUNCH_WORD} ${kinds.join('|')}`;

const isKind = (word: string | undefined, kinds: Entries['kinds']): word is LaunchKind => word !== undefined && Object.hasOwn(kinds, word);

export async function dispatch(argv: readonly string[], entries: Entries = ENTRIES): Promise<number | null> {
    const [first, kind] = argv;
    if (first !== LAUNCH_WORD) {
        await entries.command();
        return null;
    }
    if (!isKind(kind, entries.kinds)) {
        entries.err(usageLine(Object.keys(entries.kinds)));
        return USAGE_CODE;
    }
    await entries.kinds[kind]();
    return null;
}
