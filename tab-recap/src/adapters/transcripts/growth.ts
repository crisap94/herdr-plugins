import { statSync } from 'node:fs';
import type { Instant, SourcePath } from '@stateforge-labs/session-ledger';
import type { Grown, TranscriptGrowth } from '#src/ports/session-scopes.ts';

export class StatGrowth implements TranscriptGrowth {
    grew(source: SourcePath, since: Instant): Grown {
        const seen = statSync(source, { throwIfNoEntry: false });
        return seen !== undefined && seen.mtimeMs > since ? 'grew' : 'still';
    }
}
