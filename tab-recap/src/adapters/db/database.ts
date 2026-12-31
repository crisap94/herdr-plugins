import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import type { DecisionLedger } from '@stateforge-labs/session-ledger';
import type { CompactionLog } from '#src/ports/compaction-records.ts';
import type { BoundaryLog } from '#src/ports/boundaries.ts';
import type { ColumnVisibility } from '#src/ports/column-visibility.ts';
import type { GuardedLedger, GuardedRecapRecords } from '#src/ports/guarded-reads.ts';
import type { RequestPort } from '#src/ports/requests.ts';
import type { RunInputReader } from '#src/ports/run-inputs.ts';
import type { VerdictStore } from '#src/ports/verdicts.ts';
import type { SessionSourcePort } from '#src/ports/session-source.ts';
import type { LegacyStories as Stories } from '@stateforge-labs/session-ledger';
import type { RetentionPort, TabRetirement } from '#src/ports/retention.ts';
import type { ClosureReader, ClosureRecorder, ClosureRuns, ClosureSweep } from '#src/ports/closed-lanes.ts';
import type { LiveLanes, TabViewStore } from '#src/ports/tab-views.ts';
import { ClosedLanesRepository } from './closed-lanes.ts';
import { closeDatabase } from '@stateforge-labs/session-ledger-sqlite/unstable/connection.ts';
import { must } from '@stateforge-labs/session-ledger';
import { parseFsPath, type FsPath } from '#src/recap/domain/fs-path.ts';
import type { Directory } from '@stateforge-labs/session-ledger';
import type { Text } from '@stateforge-labs/session-ledger';
import type { Instant } from '@stateforge-labs/session-ledger';
import { DEFAULT_CLOSED_LANE_DAYS } from '#src/recap/domain/retention.ts';
import type { ClosedLaneDays } from '#src/recap/domain/retention.ts';
import { CompactionLogRepository } from './compaction-records.ts';
import type { DecisionBriefs } from '#src/ports/autocompact-briefs.ts';
import { ColumnVisibilityRepository } from './column-visibility.ts';
import { LedgerRepository, type LedgerMemoryHook } from './ledger.ts';
import { DecisionLedgerRepository } from './autocompact-records.ts';
import { DecisionBriefsRepository } from './autocompact-briefs.ts';
import { BoundaryLogRepository } from './boundary-read.ts';
import { openForRole } from './open.ts';
import type { NewerDatabase, Role, StaleDatabase } from './open.ts';
import { MIGRATIONS } from './schema/index.ts';
import { RecapRecordsRepository } from './recap-records.ts';
import { RequestsStore } from './requests.ts';
import { AskBookRepository } from './ask-ledger.ts';
import type { AskBook } from '#src/ports/ask-ledger.ts';
import { RunInputStore } from './run-inputs.ts';
import { VerdictRowStore } from './verdicts.ts';
import { SessionSourceStore } from './session-source.ts';
import { StoriesRepository } from './stories.ts';
import { ProposalRowsRepository } from './proposals.ts';
import { LedgerAdditionsRepository } from './ledger-additions.ts';
import type { LedgerAdditions, ProposalRows } from '#src/ports/proposal-rows.ts';
import { RetentionRepository } from './retention.ts';
import { TabViewRowStore } from './tab-views.ts';
import type { HandoffAnswerStore } from '#src/ports/handoff-answers.ts';
import { HandoffAnswerRepository } from './handoff-answers.ts';
import type { PaneNoteReader, PaneNoteWriter, WorktreeStatusReader, WorktreeStatusWriter } from '#src/ports/worktree-status.ts';
import type { PaneAlertReader, PaneAlertWriter } from '#src/ports/pane-alerts.ts';
import { PaneAlertsRepository } from './pane-alerts.ts';
import { PaneNotesRepository } from './pane-notes.ts';
import { WorktreeStatusRepository } from './worktree-status.ts';
import { TabHostsRepository } from './tab-hosts.ts';
import type { TabOwners } from '#src/ports/recap-host.ts';
import type { SessionHistory } from '#src/ports/session-history.ts';
import { SYSTEM_CLOCK } from '#src/ports/timers.ts';
import { SessionHistoryRepository } from './session-history.ts';
import { TranscriptFloors } from './transcript-floors.ts';
import type { SessionShare } from '#src/ports/session-history.ts';
import type { ScopeBook } from '#src/ports/session-scopes.ts';
import { MemoryScopeBook } from '#src/engine/scope-book.ts';
import { SessionScopesRepository } from './session-scopes.ts';
import { ScopeRetention } from './scope-retention.ts';
import { FeedCursorRepository } from './feed-cursors.ts';
import type { FeedCursors, PaneScopes } from '#src/ports/change-feed.ts';
import { MemoryOutboxRepository } from './memory-outbox.ts';
import { PaneScopesRepository } from './pane-scopes.ts';
import { StatGrowth } from '#src/adapters/transcripts/growth.ts';
import { adoptedHistory } from '#src/recap/application/scope-view.ts';

export interface Store {
    readonly kind: 'ready';
    readonly db: Database;
    readonly records: GuardedRecapRecords;
    readonly ledger: GuardedLedger;
    readonly views: TabViewStore & LiveLanes;
    readonly visibility: ColumnVisibility;
    readonly requests: RequestPort;
    readonly handoffs: HandoffAnswerStore;
    readonly compactions: CompactionLog;
    readonly asks: AskBook;
    readonly decisions: DecisionLedger;
    readonly autocompactBriefs: DecisionBriefs;
    readonly inputs: RunInputReader;
    readonly verdicts: VerdictStore;
    readonly stories: Stories;
    readonly session: SessionSourcePort;
    readonly boundaries: BoundaryLog;
    readonly retention: RetentionPort & TabRetirement;
    readonly closedLanes: ClosureRecorder & ClosureReader & ClosureRuns & ClosureSweep;
    readonly closedDays: ClosedLaneDays;
    readonly worktrees: WorktreeStatusWriter & WorktreeStatusReader;
    readonly paneNotes: PaneNoteWriter & PaneNoteReader;
    readonly paneAlerts: PaneAlertWriter & PaneAlertReader;
    readonly tabHosts: TabOwners;
    readonly sessionHistory: SessionHistory;
    readonly floors: TranscriptFloors;
    readonly scopes: ScopeBook;
    readonly scopeRetention: ScopeRetention;
    readonly proposals: ProposalRows;
    readonly additions: LedgerAdditions;
    readonly feedCursors: FeedCursors;
    readonly paneScopes: PaneScopes;
    readonly memoryOutbox: MemoryOutboxRepository;
    checkpoint(): void;
    close(): void;
}

export interface StoreSettings {
    readonly daemonVersion?: Text | null;
    readonly now?: () => Instant;
    readonly log?: (line: Text) => void;
    readonly closedDays?: ClosedLaneDays;
    readonly share?: () => SessionShare;
    readonly memoryHook?: (outbox: MemoryOutboxRepository) => LedgerMemoryHook;
}

const quiet = (): void => undefined;

export function storeOver(db: Database, options: StoreSettings = {}): Store {
    const memoryOutbox = new MemoryOutboxRepository(db);
    const ledger = new LedgerRepository(db, options.memoryHook?.(memoryOutbox) ?? null);
    const now = options.now ?? ((): Instant => SYSTEM_CLOCK.now());
    const closedDays = options.closedDays ?? DEFAULT_CLOSED_LANE_DAYS;
    const scopes = new MemoryScopeBook({ rows: new SessionScopesRepository(db, options.log ?? quiet), now, closedDays });
    const tabHosts = new TabHostsRepository(db);
    const floors = new TranscriptFloors(db);
    return {
        kind: 'ready', db, records: new RecapRecordsRepository(db, floors, options.share ?? null), ledger, views: new TabViewRowStore(db, options.daemonVersion ?? null),
        visibility: new ColumnVisibilityRepository(db), requests: new RequestsStore(db, options.now), handoffs: new HandoffAnswerRepository(db, options.now), compactions: new CompactionLogRepository(db), asks: new AskBookRepository(db, options.log), decisions: new DecisionLedgerRepository(db), autocompactBriefs: new DecisionBriefsRepository(db),
        inputs: new RunInputStore(db), verdicts: new VerdictRowStore(db),
        stories: new StoriesRepository(db, ledger), session: new SessionSourceStore(db),
        boundaries: new BoundaryLogRepository(db), retention: new RetentionRepository(db),
        closedLanes: new ClosedLanesRepository(db, closedDays),
        closedDays,
        worktrees: new WorktreeStatusRepository(db), paneNotes: new PaneNotesRepository(db), paneAlerts: new PaneAlertsRepository(db), tabHosts,
        sessionHistory: adoptedHistory(new SessionHistoryRepository(db, tabHosts, now), scopes), floors, scopes, scopeRetention: new ScopeRetention(db, new StatGrowth()),
        proposals: new ProposalRowsRepository(db), additions: new LedgerAdditionsRepository(db, ledger),
        feedCursors: new FeedCursorRepository(db), paneScopes: new PaneScopesRepository(db),
        memoryOutbox,
        checkpoint: (): void => { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); },
        close: (): void => { closeDatabase(db); },
    };
}

export const databaseFile = (stateDir: Directory): FsPath => must(parseFsPath(join(stateDir, 'tab-recap.db')));

export function openStoreAt(path: FsPath, options?: StoreSettings, role?: 'owner'): Store | NewerDatabase;
export function openStoreAt(path: FsPath, options: StoreSettings, role: Role): Store | NewerDatabase | StaleDatabase;
export function openStoreAt(path: FsPath, options: StoreSettings = {}, role: Role = 'owner'): Store | NewerDatabase | StaleDatabase {
    const opened = openForRole(path, MIGRATIONS, role);
    return opened.kind === 'ready' ? storeOver(opened.db, options) : opened;
}
