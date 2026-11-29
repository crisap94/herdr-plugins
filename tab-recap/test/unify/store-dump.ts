import { Database, type SQLQueryBindings } from 'bun:sqlite';

export interface Dump {
    readonly version: number;
    readonly tables: Readonly<Record<string, readonly string[]>>;
}

const cellOf = (value: SQLQueryBindings | undefined): SQLQueryBindings | string | undefined => (value instanceof Uint8Array ? `x'${Buffer.from(value).toString('hex')}'` : value);

const rowText = (row: Record<string, SQLQueryBindings>): string => JSON.stringify(Object.entries(row).map(([key, value]) => [key, cellOf(value)]));

const textOf = (value: SQLQueryBindings | undefined): readonly string[] => (typeof value === 'string' ? [value] : []);

export function dumpOf(path: string): Dump {
    const db = new Database(path, { readonly: true });
    try {
        const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().flatMap((row) => textOf(row['name']));
        const tables = Object.fromEntries(names.map((name) => [name, db.prepare(`SELECT * FROM "${name}"`).all().map(rowText).toSorted()]));
        const raw = db.prepare('PRAGMA user_version').get()?.['user_version'];
        const version = typeof raw === 'number' ? raw : 0;
        return { version, tables };
    } finally {
        db.close();
    }
}

export function sameRows(before: Dump, after: Dump, tables: readonly string[]): readonly string[] {
    return tables.filter((name) => JSON.stringify(before.tables[name] ?? []) !== JSON.stringify(after.tables[name] ?? []));
}

export function missingRows(before: Dump, after: Dump, table: string): readonly string[] {
    const now = new Set(after.tables[table] ?? []);
    return (before.tables[table] ?? []).filter((row) => !now.has(row));
}
