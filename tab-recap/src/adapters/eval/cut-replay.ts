import { statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { countOf, FULL_WRITER_VIEW, must, parseDirectory, type Directory, type Fact, type FactId, type LegacyEnumerator, type LegacyWriter, type Pipeline, type PositiveCount, type Text, type Workplaces } from '@stateforge-labs/session-ledger';
import { scratchStoreIn } from '#src/adapters/db/scratch.ts';
import { ClaudeTranscripts } from '#src/adapters/transcripts/claude/transcripts.ts';
import type { Cut } from '#src/eval/agent/recall-types.ts';
import { replayFile } from '#src/recap/application/replay.ts';
import { parseSessionPath, parseTabId } from '#src/recap/domain/ids.ts';
import type { FsPath } from '#src/recap/domain/fs-path.ts';

export interface ReplayParts {
    readonly scratch: FsPath;
    readonly writerIn: (work: Directory) => LegacyWriter;
    readonly enumeratorIn: (work: Directory) => LegacyEnumerator | null;
    readonly pipeline?: Pipeline;
    readonly mergeTurns: PositiveCount;
    readonly language: Text;
    readonly repos: Workplaces;
    readonly mint: () => FactId;
    readonly log: (line: Text) => void;
}

export function replayOfCut(parts: ReplayParts): (cut: Cut) => Promise<readonly Fact[]> {
    return async (cut) => {
        const scratch = scratchStoreIn(parts.scratch);
        try {
            const file = join(scratch.dir, 'cut.jsonl');
            writeFileSync(file, `${cut.lines.join('\n')}\n`);
            const writer = parts.writerIn(must(parseDirectory(join(scratch.dir, 'summarizer'))));
            const enumerator = parts.enumeratorIn(must(parseDirectory(join(scratch.dir, 'enumerator'))));
            const done = await replayFile({
                reader: new ClaudeTranscripts(), summarizer: () => writer, records: scratch.store.records, ledger: scratch.store.ledger, mint: parts.mint, repos: parts.repos, language: parts.language, log: parts.log,
                writerView: FULL_WRITER_VIEW, enumerator: () => enumerator, ...(parts.pipeline === undefined ? {} : { pipeline: parts.pipeline }),
            }, must(parseSessionPath(file)), must(parseTabId('replay:t1')), countOf(statSync(file).size), parts.mergeTurns);
            return done.facts;
        } finally {
            scratch.dispose();
        }
    };
}
