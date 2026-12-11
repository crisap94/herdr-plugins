import type { Feature } from './features.ts';

export type Millis = number;
export type HostId = 'terminal' | 'desktop';
export type EventTopic = 'index' | 'tab' | 'notice' | 'settings' | 'hosts' | 'daemon';
export type CompactionStage = 'queued' | 'joined' | 'briefing' | 'compacting' | 'restoring' | 'compacted' | 'failed' | 'unconfirmed' | 'skipped' | 'interrupted';
export type CompactionOrigin = 'operator' | 'auto' | 'request';
export type HandoffState = 'queued' | 'taken' | 'answered' | 'interrupted';
export type HostState = 'connected' | 'blind' | 'off' | 'blocked';
export type DaemonState = 'serving' | 'stopping';
export type SlotName = 'hooks' | 'view' | 'roll' | 'timing' | 'agent';
export type SettingKind = 'choice' | 'multi' | 'text' | 'number';
export type AppliesOn = 'now' | 'restart';
export type RejectWhy = 'unknown' | 'locked' | 'invalid';

export interface ListOf<T> { readonly results: readonly T[] }
export interface HealthJson { readonly isOk: true; readonly version: 1; readonly plugin: string; readonly pid: number; readonly startedAt: Millis; readonly seq: number; readonly features: readonly Feature[] }
export interface OldHealthJson { readonly ok: true }
export interface DaemonJson { readonly pid: number; readonly plugin: string; readonly startedAt: Millis; readonly beatAt: Millis; readonly state: DaemonState; readonly slots: Readonly<Record<SlotName, 'on' | 'off'>> }
export interface HostJson { readonly id: HostId; readonly url: string; readonly isOn: boolean; readonly state: HostState; readonly socket: string | null; readonly daemon: DaemonState; readonly text: string }
export interface HostChangeJson { readonly isOn?: boolean; readonly socket?: string }
export interface TabRowJson { readonly id: string; readonly url: string; readonly host: HostId; readonly isColumnHidden: boolean; readonly updatedAt: Millis; readonly [extra: string]: unknown }
export interface LeaseJson { readonly tab: string; readonly expiresAt: Millis }
export interface ColumnStateJson { readonly tab: string | null; readonly isColumnHidden: boolean; readonly text: string }
export interface OpenedJson { readonly tab: string | null; readonly isOpened: true }
export interface NeedStateJson { readonly id: string; readonly tab: string; readonly isOpen: boolean }
export interface ReplyAskJson { readonly pane: string; readonly text: string }
export interface CompactionJson { readonly id: string; readonly url: string; readonly tab: string; readonly pane: string; readonly origin: CompactionOrigin; readonly stage: CompactionStage; readonly reason: string | null; readonly createdAt: Millis; readonly updatedAt: Millis; readonly text: string }
export interface CompactionAskJson { readonly tab: string; readonly pane?: string; readonly note?: string }
export interface CompactionStartJson extends ListOf<CompactionJson> { readonly isAskingNote: boolean; readonly text: string }
export interface CompactionPreviewJson { readonly tab: string; readonly pane: string; readonly laneKind: string; readonly text: string; readonly limit: 3000; readonly noteLimit: 280 }
export interface ClosedSourceJson { readonly pane: string; readonly closedAt: Millis }
export interface ClosedLaneJson { readonly pane: string; readonly tab: string; readonly closedAt: Millis }
export interface HandoffJson { readonly id: string; readonly url: string; readonly tab: string; readonly from: string; readonly to: string; readonly state: HandoffState; readonly outcome: string | null; readonly reason: string | null; readonly createdAt: Millis; readonly updatedAt: Millis; readonly text: string | null }
export interface HandoffAskJson { readonly tab: string; readonly from: string; readonly to: string; readonly note?: string; readonly isRefreshFirst?: boolean; readonly closed?: ClosedSourceJson }
export interface HandoffPreviewAskJson { readonly tab: string; readonly from: string; readonly to?: string; readonly note?: string; readonly closed?: ClosedSourceJson }
export interface HandoffPreviewJson { readonly tab: string; readonly from: string; readonly to: string | null; readonly text: string; readonly info: string | null }
export interface SettingJson { readonly id: string; readonly env: string; readonly kind: SettingKind; readonly value: string; readonly options: readonly string[]; readonly labels?: Readonly<Record<string, string>>; readonly isOtherAllowed?: boolean; readonly isLocked: boolean; readonly appliesOn: AppliesOn }
export interface SettingsJson extends ListOf<SettingJson> { readonly effectiveLocale: string }
export interface RejectedJson { readonly id: string; readonly why: RejectWhy }
export interface SettingsSavedJson extends SettingsJson { readonly saved: readonly string[]; readonly rejected: readonly RejectedJson[]; readonly isRewriting: boolean; readonly isRestartNeeded: boolean }
export type SettingsPatchJson = Readonly<Record<string, string>>;
export interface OpenEditorAskJson { readonly tab?: string }
export interface DaemonEventJson { readonly seq: number; readonly topic: EventTopic; readonly tab: string | null; readonly at: Millis }
export interface EventListJson extends ListOf<DaemonEventJson> { readonly seq: number; readonly epoch: Millis; readonly isReset: boolean }

export type WordKind = 'api' | 'local' | 'legacy';
export type WordGroup = 'tabs' | 'lifecycle' | 'work' | 'local';
export interface WordRoute { readonly kind: WordKind; readonly group: WordGroup; readonly feature: Feature | null }
