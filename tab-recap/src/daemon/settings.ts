import type { EndpointProtocol } from '#src/adapters/harness/endpoint.ts';
import type { Locale } from '#src/i18n/index.ts';
import type { Policy } from '#src/recap/domain/policy.ts';
import type { DeciderSetting, JobAnswer, JobSetting } from '#src/recap/domain/job.ts';
import type { BriefRetention, CoverageBy, JevSettings } from '@stateforge-labs/session-ledger';
import type { Policy as WatchPolicy } from '@stateforge-labs/session-ledger';
import type { CompactTuning } from '@stateforge-labs/session-ledger';
import type { CompactTarget } from '@stateforge-labs/session-ledger';
import type { Sizing } from '#src/recap/domain/layout.ts';
import type { ClosedLaneDays } from '#src/recap/domain/retention.ts';
import type { HerdrEvents } from '#src/recap/domain/herdr-events.ts';
import type { HandoffRequests } from '#src/recap/domain/handoff-requests.ts';
import type { IdleHold } from '@stateforge-labs/session-ledger';
import type { CompactNote } from '#src/recap/domain/compact-note.ts';
import type { TelemetryTags } from '#src/recap/domain/telemetry-tags.ts';
import type { ClaudePolicyAck } from '#src/recap/domain/claude-policy-ack.ts';
import type { LibraryKey } from '#src/adapters/harness/library-constants.ts';
import type { RepairMode } from '@stateforge-labs/session-ledger';
import type { CloseEvidence, Pipeline } from '@stateforge-labs/session-ledger';
import type { Debounce } from '@stateforge-labs/session-ledger';
import type { Pacing } from '@stateforge-labs/session-ledger';
import type { Effort } from '@stateforge-labs/session-ledger';
import type { BackendChoice, BackendId, EngineMode, EnvironmentName } from '@stateforge-labs/session-ledger';
import type { PrunedWriterView, WriterView } from '@stateforge-labs/session-ledger';
import type { Count, PositiveCount } from '@stateforge-labs/session-ledger';
import type { Duration } from '@stateforge-labs/session-ledger';
import type { Text } from '@stateforge-labs/session-ledger';
import type { HarnessKind } from '#src/recap/domain/ids.ts';
import type { SessionShare } from '#src/ports/session-history.ts';
import type { SessionScopes } from '#src/ports/session-scopes.ts';

export type SettingReader = (key: EnvironmentName) => Text | undefined;
export type Glow = 'auto' | 'on' | 'off';
export type MemoryMode = 'on' | 'off';
export type Models = Readonly<Record<BackendId, Text>>;

export type SettingName =
    | 'LC_ALL'
    | 'LC_MESSAGES'
    | 'LANG'
    | 'HERDR_PLUGIN_CONFIG_DIR'
    | 'HERDR_PLUGIN_STATE_DIR'
    | 'TAB_RECAP_STATE'
    | 'TAB_RECAP_FRONTEND'
    | 'TAB_RECAP_HOSTS'
    | 'TAB_RECAP_GUI_DIR'
    | 'TAB_RECAP_REMOTE_GUI_DIR'
    | 'TAB_RECAP_LOCALE'
    | 'TAB_RECAP_RECAP_LANG'
    | 'TAB_RECAP_MODEL'
    | 'TAB_RECAP_GLOW'
    | 'TAB_RECAP_WRITER_PRUNE'
    | 'TAB_RECAP_WRITER_KEEP_NEWEST'
    | 'TAB_RECAP_WRITER_NEXT_HOURS'
    | 'TAB_RECAP_AGENTS'
    | 'TAB_RECAP_SCREEN_AGENTS'
    | 'TAB_RECAP_TABS'
    | 'TAB_RECAP_BACKEND'
    | 'TAB_RECAP_HERDR_EVENTS'
    | 'TAB_RECAP_CUSTOM_CMD'
    | 'TAB_RECAP_EFFORT'
    | 'TAB_RECAP_PIPELINE'
    | 'TAB_RECAP_WRITER_CLOSE_EVIDENCE'
    | 'TAB_RECAP_WRITER_ANSWER'
    | 'TAB_RECAP_RUN_DEBOUNCE_MS'
    | 'TAB_RECAP_RUN_PACING'
    | 'TAB_RECAP_RUN_QUIET_MS'
    | 'TAB_RECAP_RUN_MAX_WAIT_MS'
    | 'TAB_RECAP_RECONCILE_EVERY'
    | 'TAB_RECAP_WIDTH'
    | 'TAB_RECAP_MIN_COLS'
    | 'TAB_RECAP_MAX_COLS'
    | 'TAB_RECAP_MIN_TAB_COLS'
    | 'TAB_RECAP_GIVE_UP_MS'
    | 'TAB_RECAP_CLOSE_GRACE_MS'
    | 'TAB_RECAP_COMPACT_TARGET'
    | 'TAB_RECAP_COMPACT_HINT'
    | 'TAB_RECAP_CONTEXT_WINDOW'
    | 'TAB_RECAP_KEEP_INPUT_DAYS'
    | 'TAB_RECAP_KEEP_BRIEF_DAYS'
    | 'TAB_RECAP_CURATOR_REPAIR'
    | 'TAB_RECAP_AUTOCOMPACT_COVERAGE_BY'
    | 'TAB_RECAP_AUTOCOMPACT_COVERAGE_MODEL'
    | 'TAB_RECAP_AUTOCOMPACT_COVERAGE_EFFORT'
    | 'TAB_RECAP_KEEP_DAYS'
    | 'TAB_RECAP_CLOSED_LANE_DAYS'
    | 'TAB_RECAP_TIMEOUT_MS'
    | 'TAB_RECAP_HANDOFF_REQUESTS'
    | 'TAB_RECAP_AUTOCOMPACT_HOLD_IDLE'
    | 'TAB_RECAP_COMPACT_NOTE'
    | 'TAB_RECAP_TELEMETRY_TAGS'
    | 'TAB_RECAP_CLAUDE_POLICY_ACK'
    | 'TAB_RECAP_SESSION_SHARE'
    | 'TAB_RECAP_SESSION_SCOPES'
    | 'TAB_RECAP_ENGINE'
    | 'TAB_RECAP_ENGINE_URL'
    | 'TAB_RECAP_ENDPOINT_URL'
    | 'TAB_RECAP_ENDPOINT_PROTOCOL'
    | 'TAB_RECAP_ENDPOINT_KEY_ENV'
    | 'TAB_RECAP_MEMORY'
    | 'TAB_RECAP_REDACT_PATTERNS'
    | 'TAB_RECAP_HINDSIGHT_URL'
    | 'TAB_RECAP_HINDSIGHT_KEY_ENV'
    | 'TAB_RECAP_AGENT_TOOLS'
    | 'TAB_RECAP_AUTOCOMPACT'
    | 'TAB_RECAP_AUTOCOMPACT_AT'
    | 'TAB_RECAP_AUTOCOMPACT_BY'
    | 'TAB_RECAP_AUTOCOMPACT_EFFORT'
    | 'TAB_RECAP_AUTOCOMPACT_MISSED_FACTS'
    | 'TAB_RECAP_AUTOCOMPACT_MODEL'
    | 'TAB_RECAP_AUTOCOMPACT_STYLE'
    | 'TAB_RECAP_COMPACT_BY'
    | 'TAB_RECAP_COMPACT_EFFORT'
    | 'TAB_RECAP_COMPACT_MODEL'
    | 'TAB_RECAP_CURATE_BY'
    | 'TAB_RECAP_CURATE_EFFORT'
    | 'TAB_RECAP_CURATE_MODEL'
    | 'TAB_RECAP_REVIEW_BY'
    | 'TAB_RECAP_REVIEW_EFFORT'
    | 'TAB_RECAP_REVIEW_MODEL'
    | 'TAB_RECAP_GIT_NOTE'
    | 'TAB_RECAP_HOOKS'
    | 'TAB_RECAP_HOOKS_RESTORE'
    | 'TAB_RECAP_HOOKS_REBIND'
    | 'TAB_RECAP_HOOKS_FEED'
    | 'TAB_RECAP_JUDGE_BY'
    | 'TAB_RECAP_JUDGE_EFFORT'
    | 'TAB_RECAP_JUDGE_MODEL'
    | 'TAB_RECAP_SELF_ROLL'
    | 'TAB_RECAP_TIMING_EVENTS'
    | 'TAB_RECAP_VIEW_SERVER';

export interface CompactionSettings {
    readonly target: CompactTarget;
    readonly hint: Count | null;
    readonly window: PositiveCount | null;
}

export interface Settings {
    readonly backend: BackendChoice;
    readonly models: Models;
    readonly customCommand: Text;
    readonly effort: Effort;
    readonly pipeline: Pipeline;
    readonly writerCloseEvidence: CloseEvidence;
    readonly writerAnswer?: JobAnswer;
    readonly recapDebounce: Debounce;
    readonly pacing: Pacing;
    readonly reconcileEvery: PositiveCount;
    readonly locale: Locale;
    readonly recapLanguage: Text;
    readonly sizing: Sizing;
    readonly policy: Policy;
    readonly screenAgents: readonly HarnessKind[];
    readonly compaction: CompactionSettings;
    readonly brief: JobSetting;
    readonly judge: JobSetting;
    readonly keepInputDays: Count;
    readonly keepBrief: BriefRetention;
    readonly curator: JobSetting;
    readonly curatorRepair: RepairMode;
    readonly review: JobSetting;
    readonly autocompact: WatchPolicy;
    readonly tuning: CompactTuning;
    readonly decider: DeciderSetting;
    readonly coverage: CoverageBy;
    readonly coverageJob: DeciderSetting;
    readonly jev: JevSettings;
    readonly keepDays: Count;
    readonly closedLaneDays: ClosedLaneDays;
    readonly glow: Glow;
    readonly timeoutMs: Duration;
    readonly herdrEvents: HerdrEvents;
    readonly handoffRequests: HandoffRequests;
    readonly holdIdle: IdleHold;
    readonly compactNote: CompactNote;
    readonly writerView: WriterView;
    readonly writerViewSettings: PrunedWriterView;
    readonly telemetryTags: TelemetryTags;
    readonly claudePolicyAck: ClaudePolicyAck;
    readonly policyAcks?: Readonly<Record<LibraryKey, ClaudePolicyAck>>;
    readonly sessionShare: SessionShare;
    readonly sessionScopes: SessionScopes;
    readonly engine: EngineMode;
    readonly engineUrl: Text;
    readonly endpointUrl: Text;
    readonly endpointProtocol: EndpointProtocol;
    readonly endpointKeyEnv: Text;
    readonly memory: MemoryMode;
    readonly redactPatterns: Text;
    readonly hindsightUrl: Text;
    readonly hindsightKeyEnv: Text;
}

export type SettingGet = (name: SettingName) => Text | undefined;
