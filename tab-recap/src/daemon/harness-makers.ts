import { noticing } from '#src/adapters/harness/confinement-notice.ts';
import { CustomHarnessPort } from '#src/adapters/harness/custom.ts';
import { EndpointHarnessPort } from '#src/adapters/harness/endpoint.ts';
import { LIBRARY_IDS, LibraryHarnessPort } from '#src/adapters/harness/library.ts';
import type { Acknowledgement, HarnessRuntime, LibraryId } from '#src/adapters/harness/library.ts';
import type { BackendHarness, LogLine } from '#src/ports/harness.ts';
import type { BackendId } from '@stateforge-labs/session-ledger';
import { fsPathOf } from '#src/recap/domain/fs-path.ts';
import { textOf } from '@stateforge-labs/session-ledger';
import { uncheckedMilliseconds } from '#src/recap/domain/ids.ts';
import type { Milliseconds } from '@stateforge-labs/session-ledger';
import type { Directory } from '@stateforge-labs/session-ledger';
import type { Settings } from './config.ts';
import { JOB_TAG_BY_CALL } from '#src/recap/domain/job-tag.ts';
import type { JobCall, JobTag } from '#src/recap/domain/job-tag.ts';

export const jobTagFor = (config: Pick<Settings, 'telemetryTags'>, call: JobCall): JobTag | undefined => config.telemetryTags === 'on' ? JOB_TAG_BY_CALL[call] : undefined;

export type Make = (config: Settings, work: Directory, runtime: HarnessRuntime, jobTag?: JobTag, log?: LogLine) => BackendHarness;

const timeoutOf = (config: Settings): Milliseconds => uncheckedMilliseconds(config.timeoutMs);

const ackFor = (config: Settings, id: LibraryId): Acknowledgement => {
    const chosen = config.policyAcks?.[id] ?? (id === LIBRARY_IDS.claude ? config.claudePolicyAck : 'off');
    return chosen === 'on' ? 'acknowledged' : 'unacknowledged';
};

export const MAKERS: Readonly<Record<BackendId, Make>> = {
    claude: (config, _work, runtime, jobTag, log) => noticing(new LibraryHarnessPort(runtime, LIBRARY_IDS.claude, timeoutOf(config), jobTag, ackFor(config, LIBRARY_IDS.claude)), log),
    codex: (config, _work, runtime, jobTag, log) => noticing(new LibraryHarnessPort(runtime, LIBRARY_IDS.codex, timeoutOf(config), jobTag, ackFor(config, LIBRARY_IDS.codex)), log),
    opencode: (config, _work, runtime, jobTag, log) => noticing(new LibraryHarnessPort(runtime, LIBRARY_IDS.opencode, timeoutOf(config), jobTag, ackFor(config, LIBRARY_IDS.opencode)), log),
    antigravity: (config, _work, runtime, jobTag, log) => noticing(new LibraryHarnessPort(runtime, LIBRARY_IDS.antigravity, timeoutOf(config), jobTag, ackFor(config, LIBRARY_IDS.antigravity)), log),
    custom: (config, work) => new CustomHarnessPort(textOf(config.customCommand), fsPathOf(work), timeoutOf(config)),
    endpoint: (config) => new EndpointHarnessPort({ url: config.endpointUrl, protocol: config.endpointProtocol, keyEnv: config.endpointKeyEnv, timeoutMs: timeoutOf(config) }),
};
