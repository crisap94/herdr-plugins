import { statSync } from 'node:fs';
import type { Count, Instant, SourcePath } from '@stateforge-labs/session-ledger';
import type { Grown, TranscriptGrowth } from '#src/ports/session-scopes.ts';

export class StatGrowth implements TranscriptGrowth {
    grew(source: SourcePath, cursor: Count, since: Instant): Grown {
        const seen = statSync(source, { throwIfNoEntry: false });
        return seen !== undefined && (seen.size > cursor || seen.mtimeMs > since) ? 'grew' : 'still';
    }
}
