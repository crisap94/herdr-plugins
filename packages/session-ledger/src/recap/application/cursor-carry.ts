import type { SessionCursor } from '#src/ports/recap-records.ts';
import { textOf } from '#src/recap/domain/text.ts';
import { cursorOf, sourcePathOf, UNREAD, type Position, type SessionReader } from '#src/ports/transcripts.ts';
import type { SessionId } from '#src/contract/ids.ts';

const positionOf = (seat: SessionCursor): Position => ({ cursor: cursorOf(seat.cursor), tail: seat.tail === null ? null : textOf(seat.tail) });

export interface CarryAsk {
    readonly session: SessionId | null;
    readonly cursors: readonly SessionCursor[];
    readonly wanted: SessionCursor;
    readonly reader: SessionReader;
}

export class CursorCarry {
    async cursorFor(ask: CarryAsk): Promise<SessionCursor> {
        const { session, cursors, wanted, reader } = ask;
        const exact = cursors.find((c) => c.transcript === wanted.transcript && c.agent === wanted.agent);
        if (session === null || reader.carry === undefined) return exact ?? wanted;
        const floor = exact?.cursor ?? wanted.cursor;
        const ahead = cursors.filter((c) => c.agent === wanted.agent && c.transcript !== wanted.transcript && c.cursor > floor);
        for (let pending = ahead; pending.length > 0; ) {
            const other = pending.reduce((far, c) => (c.cursor > far.cursor ? c : far));
            const carried = await this.carriedFrom(ask, other);
            if (carried !== undefined) return carried;
            pending = pending.filter((c) => c !== other);
        }
        return exact ?? wanted;
    }

    private async carriedFrom(ask: CarryAsk, old: SessionCursor): Promise<SessionCursor | undefined> {
        const { wanted, reader } = ask;
        if (reader.carry === undefined) return undefined;
        const at = await reader.carry({ kind: 'located', source: sourcePathOf(old.transcript) }, { kind: 'located', source: sourcePathOf(wanted.transcript) }, positionOf(old));
        return at.cursor === UNREAD.cursor ? undefined : { ...old, ...at, transcript: wanted.transcript };
    }
}
