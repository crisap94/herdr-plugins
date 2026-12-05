import type { Clock, Directory, FactId, LegacyEnumerator, LegacyWriter, Pipeline, Text, Workplaces } from '@stateforge-labs/session-ledger';
import type { Acknowledgement, HarnessRuntime } from '#src/adapters/harness/library.ts';
import type { FsPath } from '#src/recap/domain/fs-path.ts';

export interface EvalWorld {
    readonly runtime: HarnessRuntime;
    readonly clock: Clock;
    readonly commit: Text;
    readonly home: FsPath;
    readonly state: FsPath;
    readonly repository: FsPath;
    readonly acknowledgement: Acknowledgement;
    readonly log: (line: Text) => void;
    readonly print: (line: Text) => void;
    readonly mint: () => FactId;
}

export interface RecallWorld extends EvalWorld {
    readonly writerIn: (work: Directory) => LegacyWriter;
    readonly enumeratorIn: (work: Directory) => LegacyEnumerator | null;
    readonly pipeline?: Pipeline;
    readonly repos: Workplaces;
    readonly language: Text;
}
