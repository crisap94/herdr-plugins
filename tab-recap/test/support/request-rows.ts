import type { Database } from 'bun:sqlite';
import { and, asc, eq, isNotNull } from 'drizzle-orm';
import { handoffIdOf } from '#src/adapters/db/handoff-ids.ts';
import { ormOf } from '#src/adapters/db/orm.ts';
import { request as requestTable } from '#src/adapters/db/drizzle/index.ts';

interface Held {
    readonly db: Database;
}

const KIND = { refresh: 'refresh', visibility: 'visibility', compact: 'compact', curate: 'curate', handoff: 'handoff' } as const;

type Kind = (typeof KIND)[keyof typeof KIND];

function rowsOf(store: Held, kind: Kind): readonly (typeof requestTable.$inferSelect)[] {
    const orm = ormOf(store.db);
    const rows = orm.select().from(requestTable).where(eq(requestTable.kind, kind)).orderBy(asc(requestTable.id)).all();
    orm.delete(requestTable).where(eq(requestTable.kind, kind)).run();
    return rows;
}

export const countOfRows = (store: Held): number => ormOf(store.db).select().from(requestTable).all().length;

export function requestRows(store: Held): {
    readonly refreshes: () => readonly string[];
    readonly visibilities: () => readonly { readonly target: string; readonly visibility: string }[];
    readonly compactions: () => readonly { readonly tab: string; readonly pane: string | null; readonly note: string | null; readonly origin: string; readonly answer?: string }[];
    readonly curations: () => readonly string[];
    readonly handoffs: () => readonly { readonly id: string; readonly tab: string; readonly answer: string | null }[];
    readonly answered: () => readonly { readonly pane: string; readonly answer: string }[];
} {
    const word: Readonly<Record<string, string>> = { toggle: 'toggle', hide: 'hidden', show: 'shown' };
    return {
        refreshes: () => [...new Set(rowsOf(store, KIND.refresh).map((row) => row.target))],
        visibilities: () => rowsOf(store, KIND.visibility).map((row) => ({ target: row.target, visibility: word[row.hidden ?? ''] ?? 'shown' })),
        compactions: () => rowsOf(store, KIND.compact).map((row) => (Object.assign({ tab: row.target, pane: row.pane, note: row.note, origin: row.origin }, row.answer === null ? {} : { answer: row.answer }))),
        curations: () => [...new Set(rowsOf(store, KIND.curate).map((row) => row.target))],
        handoffs: () => rowsOf(store, KIND.handoff).map((row) => ({ id: String(handoffIdOf(row.id)), tab: row.target, answer: row.answer })),
        answered: () => {
            const orm = ormOf(store.db);
            const where = and(eq(requestTable.kind, KIND.compact), isNotNull(requestTable.answer));
            const rows = orm.select().from(requestTable).where(where).orderBy(asc(requestTable.id)).all();
            orm.delete(requestTable).where(where).run();
            return rows.flatMap((row) => (row.pane === null || row.answer === null ? [] : [{ pane: row.pane, answer: row.answer }]));
        },
    };
}
