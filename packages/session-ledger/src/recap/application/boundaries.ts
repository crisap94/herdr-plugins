import { brand, type Brand } from '#src/recap/domain/brand.ts';
import type { Instant } from '#src/recap/domain/time.ts';
import type { LegacyFollowedSession } from '#src/recap/domain/followed-session-shape.ts';
import type { SessionMark } from '#src/recap/domain/boundary.ts';
import type { Chunk } from '#src/ports/transcripts.ts';
import { countOf } from '#src/recap/domain/count.ts';

export type Advanced = Brand<boolean, 'Advanced'>;

export const ADVANCED = brand<boolean, 'Advanced'>(true);
export const NOT_ADVANCED = brand<boolean, 'Advanced'>(false);

export interface Read {
    readonly session: Pick<LegacyFollowedSession, 'key'>;
    readonly chunk: Chunk | null;
}

export function marksOf(reads: readonly Read[], now: Instant, advanced: Advanced): readonly SessionMark[] {
    return reads.flatMap((read) => (read.chunk?.marks ?? []).flatMap((mark) => {
        if (mark.kind !== 'compacted' || (mark.at === null && !advanced) || read.chunk === null) {
            return [];
        }
        return [{
            key: read.session.key, at: mark.at ?? now, cursor: countOf(read.chunk.position.cursor),
            ...(mark.tokensBefore === undefined ? {} : { tokensBefore: mark.tokensBefore }),
            ...(mark.tokensAfter === undefined ? {} : { tokensAfter: mark.tokensAfter }),
            ...(mark.tookMs === undefined ? {} : { tookMs: mark.tookMs }),
            ...(mark.trigger === undefined ? {} : { trigger: mark.trigger }),
        }];
    }));
}
