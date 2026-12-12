import type { Duration, Instant, NonEmptyText, Text, Unknown } from '@stateforge-labs/session-ledger';
import type { Flag } from '#src/recap/domain/gui-tab-parts.ts';
import type { Pid } from '#src/recap/domain/pid.ts';
import type { CompactionId, HandoffId, ScopeId, SessionKey } from '#src/recap/domain/ids.ts';
import type { RecapHostName } from '#src/ports/recap-host.ts';
import type { AppliesOn, CompactionOrigin, CompactionStage, DaemonState, ErrorWord, HandoffState, HostState, RejectWhy, SettingKind, SlotName } from '#src/wire/api/index.ts';

export type Ok<T> = { readonly kind: 'ok'; readonly value: T };
export type Refused<R extends ErrorWord> = { readonly kind: 'refused'; readonly reason: R; readonly detail: Text | null };
export type CommandResult<T, R extends ErrorWord = never> = Ok<T> | Refused<R> | Unknown;
export type Answer<T, R extends ErrorWord = never> = Promise<CommandResult<T, R>>;

export type ColumnTarget = ScopeId | 'all';
export type CurateMode = 'force-held-run' | 'facts-on-hand';
export interface RefreshView { readonly tab: ScopeId; readonly host: RecapHostName; readonly isQueued: Flag }
export interface ColumnView { readonly tab: ScopeId | null; readonly isColumnHidden: Flag; readonly text: Text }
export interface CurateView { readonly tab: ScopeId; readonly outcome: 'ran' | 'joined' }
export interface CompactionAskIn { readonly tab: ScopeId; readonly pane: SessionKey | null; readonly note: Text | null; readonly origin: CompactionOrigin; readonly keepsUnsupported?: Flag }
export interface CompactionView { readonly id: CompactionId; readonly tab: ScopeId; readonly pane: SessionKey; readonly origin: CompactionOrigin; readonly stage: CompactionStage; readonly reason: Text | null; readonly createdAt: Instant; readonly updatedAt: Instant; readonly text: Text }
export interface CompactionStarted { readonly compactions: readonly CompactionView[]; readonly isAskingNote: Flag; readonly text: Text }
export interface CompactionPreviewView { readonly tab: ScopeId; readonly pane: SessionKey; readonly laneKind: Text; readonly text: Text }
export interface ClosedSourceIn { readonly pane: SessionKey; readonly closedAt: Instant }
export interface HandoffAskIn { readonly tab: ScopeId; readonly from: SessionKey; readonly to: SessionKey; readonly note: Text | null; readonly isRefreshFirst: Flag; readonly closed: ClosedSourceIn | null }
export interface HandoffPreviewAskIn { readonly tab: ScopeId; readonly from: SessionKey; readonly to: SessionKey | null; readonly note: Text | null; readonly closed: ClosedSourceIn | null }
export interface HandoffView { readonly id: HandoffId; readonly tab: ScopeId; readonly from: SessionKey; readonly to: SessionKey; readonly state: HandoffState; readonly outcome: Text | null; readonly reason: Text | null; readonly createdAt: Instant; readonly updatedAt: Instant; readonly text: Text | null }
export interface HandoffPreviewView { readonly tab: ScopeId; readonly from: SessionKey; readonly to: SessionKey | null; readonly text: Text; readonly info: Text | null }
export interface ClosedLaneView { readonly pane: SessionKey; readonly tab: ScopeId; readonly closedAt: Instant }
export interface NeedView { readonly id: NonEmptyText; readonly tab: ScopeId; readonly isOpen: Flag }
export interface ReplyAskIn { readonly tab: ScopeId; readonly need: NonEmptyText; readonly pane: SessionKey; readonly text: Text }
export interface HostChangeIn { readonly isOn: Flag | null; readonly socket: Text | null }
export interface HostView { readonly id: RecapHostName; readonly isOn: Flag; readonly state: HostState; readonly socket: Text | null; readonly daemon: DaemonState; readonly text: Text }
export interface DaemonView { readonly pid: Pid; readonly plugin: Text; readonly startedAt: Instant; readonly beatAt: Instant; readonly state: DaemonState; readonly slots: Readonly<Record<SlotName, 'on' | 'off'>> }
export interface OpenedView { readonly tab: ScopeId | null; readonly isOpened: Flag }
export interface SettingView { readonly id: NonEmptyText; readonly env: NonEmptyText; readonly kind: SettingKind; readonly value: Text; readonly options: readonly Text[]; readonly labels: ReadonlyMap<Text, Text> | null; readonly isOtherAllowed: Flag; readonly isLocked: Flag; readonly appliesOn: AppliesOn }
export interface SettingsView { readonly settings: readonly SettingView[]; readonly effectiveLocale: Text }
export interface RejectedSetting { readonly id: Text; readonly why: RejectWhy }
export interface SettingsSaveView extends SettingsView { readonly saved: readonly NonEmptyText[]; readonly rejected: readonly RejectedSetting[]; readonly isRewriting: Flag; readonly isRestartNeeded: Flag }

type CompactRefusal = 'note-too-long' | 'unknown-tab' | 'unknown-pane' | 'not-a-lane' | 'unsupported';
type NeedRefusal = 'unknown-tab' | 'unknown-need' | 'not-a-need' | 'not-open';

export interface DaemonCommands {
    refresh(tab: ScopeId): Answer<RefreshView, 'unknown-tab'>;
    toggleColumn(target: ColumnTarget): Answer<ColumnView, 'unknown-tab'>;
    compact(ask: CompactionAskIn): Answer<CompactionStarted, CompactRefusal>;
    curate(tab: ScopeId, mode: CurateMode): Answer<CurateView, 'unknown-tab'>;
    handoff(ask: HandoffAskIn): Answer<HandoffView, 'note-too-long' | 'unknown-tab' | 'unknown-pane' | 'handoff-refused' | 'unsupported'>;
    answerNeed(tab: ScopeId, need: NonEmptyText): Answer<NeedView, NeedRefusal>;
    replyToNeed(ask: ReplyAskIn): Answer<NeedView, NeedRefusal | 'unknown-pane' | 'reply-too-long' | 'empty-reply' | 'typing-busy' | 'blocked' | 'unsupported'>;
    saveSettings(values: ReadonlyMap<NonEmptyText, Text>): Answer<SettingsSaveView>;
    changeHost(host: RecapHostName, change: HostChangeIn): Answer<HostView, 'validation' | 'daemon-stopping'>;
    restart(): Answer<DaemonView, 'daemon-stopping'>;
    openView(tab: ScopeId): Answer<OpenedView, 'unknown-tab'>;
    openSettingsEditor(tab: ScopeId | null): Answer<OpenedView, 'setup-busy'>;
}

export interface DaemonReads {
    daemon(): Answer<DaemonView>;
    hosts(): Answer<readonly HostView[]>;
    settings(): Answer<SettingsView>;
    compaction(id: CompactionId): Answer<CompactionView, 'unknown-compaction'>;
    handoffById(id: HandoffId, wait: Duration | null, gone: AbortSignal): Answer<HandoffView, 'unknown-handoff'>;
    closedLanes(tab: ScopeId): Answer<readonly ClosedLaneView[], 'unknown-tab'>;
    previewCompaction(ask: CompactionAskIn): Answer<CompactionPreviewView, CompactRefusal>;
    previewHandoff(ask: HandoffPreviewAskIn): Answer<HandoffPreviewView, 'note-too-long' | 'unknown-tab' | 'unknown-pane' | 'handoff-refused' | 'source-unavailable'>;
}

export interface DaemonApiPort extends DaemonCommands, DaemonReads {}
