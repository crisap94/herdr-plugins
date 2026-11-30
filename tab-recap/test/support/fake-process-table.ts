import { must, textOf, type Text } from '@stateforge-labs/session-ledger';
import { parsePid, type Pid } from '#src/recap/domain/pid.ts';
import type { Liveness, ProcessTable } from '#src/adapters/os/process-table.ts';

export interface ProcessRow {
    readonly pid: Pid;
    readonly command: Text | null;
    readonly alive: Liveness;
}

export const processRow = (pid: number, command: string | null, alive: Liveness = 'live'): ProcessRow => ({ pid: must(parsePid(pid)), command: command === null ? null : textOf(command), alive });

export class FakeProcessTable implements ProcessTable {
    private readonly rows = new Map<Pid, ProcessRow>();

    constructor(rows: readonly ProcessRow[] = []) {
        for (const row of rows) {
            this.put(row);
        }
    }

    put(row: ProcessRow): void {
        this.rows.set(row.pid, row);
    }

    exit(pid: Pid): void {
        const row = this.rows.get(pid);
        if (row !== undefined) {
            this.rows.set(pid, { ...row, alive: 'dead' });
        }
    }

    alive(pid: Pid): Liveness {
        return this.rows.get(pid)?.alive ?? 'dead';
    }

    command(pid: Pid): Text | null {
        const row = this.rows.get(pid);
        return row === undefined || row.alive === 'dead' ? null : row.command;
    }
}
